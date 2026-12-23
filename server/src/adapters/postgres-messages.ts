import { z } from "zod";
import type { Message } from "../../../client/src/types";
import type {
  AcceptOutcome,
  MailStore,
  MessageToStore,
} from "../application/mail-store";
import { EVENT_TYPE, MESSAGE_STATUS } from "../constants";
import type { Database, Query } from "./postgres-database";
import { appendEvents } from "./postgres-events";
import {
  CURRENT_START,
  CURRENT_USED,
  SECONDS_LEFT,
} from "./postgres-key-window";
import { eventRow, messageRow, readOne, readPage } from "./postgres-rows";

const COLUMNS = `m.id, m.key_id, m.provider, m.status, m.sender, m."to", m.cc,
  m.bcc, m.subject, m.template, m.template_version, m.attempts, m.last_failure,
  m.provider_message_id, m.created_at, m.sent_at,
  case when m.status = '${MESSAGE_STATUS.queued}' then m.next_attempt_at end as next_attempt_at`;

/** The row lock makes one key's messages take turns, so neither its limit nor an idempotency key can be passed by two at once. */
const LOCK_KEY = `
  select k.provider, k.paused is not null as is_paused,
    (k.revoked_at is not null or k.expires_at <= pg_catalog.now()) is true as is_ended
  from mail.keys k where k.id = $1 for no key update`;

const lockedKeyRow = z.object({
  provider: z.string().nullable(),
  is_paused: z.boolean(),
  is_ended: z.boolean(),
});

/** Asked again now that the lock is held: the clock may have entered a new window meanwhile. */
const COUNT = `
  update mail.keys k
  set used = ${CURRENT_USED} + $2, window_started_at = ${CURRENT_START}
  where k.id = $1 and ${CURRENT_USED} + $2 <= k.limit_recipients
  returning 1`;

const EARLIER = `
  select ${COLUMNS}, m.fingerprint = $3 as is_same
  from mail.messages m where m.key_id = $1 and m.idempotency_key = $2`;

const INSERT = `
  insert into mail.messages as m
    (id, key_id, provider, status, sender, "to", cc, bcc, recipients, subject,
     template, template_version, sealed_content, idempotency_key, fingerprint,
     next_attempt_at)
  values ($1, $2, $3, '${MESSAGE_STATUS.queued}', $4, $5, $6, $7, $8, $9,
          $10, $11, $12, $13, $14, pg_catalog.now())
  returning ${COLUMNS}`;

const CANCEL = `
  update mail.messages m
  set status = '${MESSAGE_STATUS.canceled}', next_attempt_at = null, sealed_content = null
  where m.id = $1 and m.key_id = $2 and m.status = '${MESSAGE_STATUS.queued}'
  returning ${COLUMNS}`;

const EVENTS = `
  select e.id, e.type, e.recipient, e.bounce_kind, e.occurred_at
  from mail.events e where e.message_id = $1 order by e.id`;

async function earlierOutcome(
  sql: Query,
  message: MessageToStore,
): Promise<AcceptOutcome | null> {
  const { keyId, idempotencyKey, fingerprint } = message;
  if (idempotencyKey === null || fingerprint === null) return null;
  const [row] = await sql.query(EARLIER, [
    keyId,
    idempotencyKey,
    Buffer.from(fingerprint),
  ]);
  if (row === undefined) return null;
  if (row.is_same !== true) return { kind: "reused" };
  return { kind: "replayed", message: messageRow.parse(row) };
}

async function inserted(
  sql: Query,
  message: MessageToStore,
  provider: string,
  recipients: number,
): Promise<Message> {
  const { fingerprint, template } = message;
  const [row] = await sql.query(INSERT, [
    message.id,
    message.keyId,
    provider,
    message.sender,
    message.to,
    message.cc,
    message.bcc,
    recipients,
    message.subject,
    template?.name ?? null,
    template?.version ?? null,
    message.sealedContent,
    message.idempotencyKey,
    fingerprint === null ? null : Buffer.from(fingerprint),
  ]);
  await appendEvents(sql, message.id, [{ type: EVENT_TYPE.queued }]);
  return messageRow.parse(row);
}

const secondsRow = z.object({ seconds: z.number() });

type MessageStore = Pick<
  MailStore,
  "accept" | "message" | "messages" | "cancel"
>;

export function createPostgresMessages(database: Database): MessageStore {
  return {
    accept: (message) =>
      database.transaction(async (sql): Promise<AcceptOutcome> => {
        const { keyId } = message;
        const key = await readOne(sql, lockedKeyRow, LOCK_KEY, [keyId]);
        if (key === null || key.is_ended || key.provider === null) {
          return { kind: "ended" };
        }
        const earlier = await earlierOutcome(sql, message);
        if (earlier !== null) return earlier;
        if (key.is_paused) return { kind: "paused" };

        const { to, cc, bcc } = message;
        const recipients = to.length + cc.length + bcc.length;
        const counted = await sql.query(COUNT, [keyId, recipients]);
        if (counted.length === 0) {
          const [row] = await sql.query(
            `select ${SECONDS_LEFT} as seconds from mail.keys k where k.id = $1`,
            [keyId],
          );
          const retryAfterSeconds = secondsRow.parse(row).seconds;
          return { kind: "over_limit", retryAfterSeconds };
        }
        const queued = await inserted(sql, message, key.provider, recipients);
        return { kind: "accepted", message: queued };
      }),
    async message(id, keyId) {
      const message = await readOne(
        database,
        messageRow,
        `select ${COLUMNS} from mail.messages m
         where m.id = $1 and ($2::pg_catalog.uuid is null or m.key_id = $2)`,
        [id, keyId],
      );
      if (message === null) return null;
      const rows = await database.query(EVENTS, [id]);
      return { ...message, events: rows.map((row) => eventRow.parse(row)) };
    },
    messages: ({ limit, after }, keyId) =>
      readPage(
        database,
        {
          text: `select ${COLUMNS} from mail.messages m
                 where ($1::pg_catalog.uuid is null or m.id < $1)
                   and ($2::pg_catalog.uuid is null or m.key_id = $2)
                 order by m.id desc`,
          values: [after, keyId],
        },
        { schema: messageRow, limit, keyOf: (row) => row.id },
      ),
    cancel: (id, keyId) =>
      database.transaction(async (sql) => {
        const canceled = await readOne(sql, messageRow, CANCEL, [id, keyId]);
        if (canceled !== null) {
          await appendEvents(sql, id, [{ type: EVENT_TYPE.canceled }]);
          return canceled;
        }
        const rows = await sql.query(
          "select 1 from mail.messages m where m.id = $1 and m.key_id = $2",
          [id, keyId],
        );
        return rows.length === 0 ? "missing" : "too_late";
      }),
  };
}
