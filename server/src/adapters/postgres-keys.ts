import { z } from "zod";
import type { KeyChange, MailStore } from "../application/mail-store";
import { EVENT_TYPE, MESSAGE_STATUS, PAUSE_REASON } from "../constants";
import type { Database } from "./postgres-database";
import { appendEvents } from "./postgres-events";
import { CURRENT_USED } from "./postgres-key-window";
import { keyRow, readOne, readPage } from "./postgres-rows";

const COLUMNS = `k.id, k.name, k.hint, k.provider, k.allowed_senders,
  k.limit_recipients, k.limit_per, ${CURRENT_USED} as used, k.paused,
  k.created_at, k.expires_at, k.revoked_at`;

const CREATE = `
  insert into mail.keys as k
    (id, name, hash, hint, provider, allowed_senders, limit_recipients, limit_per, expires_at)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  returning ${COLUMNS}`;

/** A new window starts empty: what was counted by the hour says nothing about the day. */
const CHANGE = `
  update mail.keys k set
    name = coalesce($2, k.name),
    provider = coalesce($3, k.provider),
    allowed_senders = coalesce($4::pg_catalog.text[], k.allowed_senders),
    limit_recipients = coalesce($5, k.limit_recipients),
    limit_per = coalesce($6, k.limit_per),
    used = case when k.limit_per = coalesce($6, k.limit_per) then k.used else 0 end,
    window_started_at = case when k.limit_per = coalesce($6, k.limit_per)
      then k.window_started_at else pg_catalog.now() end,
    expires_at = case when $7 then $8::pg_catalog.timestamptz else k.expires_at end,
    paused = case $9::pg_catalog.bool
      when true then coalesce(k.paused, '${PAUSE_REASON.admin}')
      when false then null
      else k.paused end,
    resumed_at = case when $9 = false then pg_catalog.now() else k.resumed_at end
  where k.id = $1
  returning ${COLUMNS}`;

const REVOKE = `
  update mail.keys k set revoked_at = coalesce(k.revoked_at, pg_catalog.now())
  where k.id = $1
  returning ${COLUMNS}`;

const CANCEL_WAITING = `
  update mail.messages m
  set status = '${MESSAGE_STATUS.canceled}', next_attempt_at = null, sealed_content = null
  where m.key_id = $1 and m.status = '${MESSAGE_STATUS.queued}'
  returning m.id`;

const CALLER = `
  select k.id, k.allowed_senders from mail.keys k
  where k.hash = $1 and k.revoked_at is null
    and (k.expires_at is null or k.expires_at > pg_catalog.now())`;

const callerRow = z
  .object({ id: z.string(), allowed_senders: z.array(z.string()) })
  .transform((row) => ({ id: row.id, allowedSenders: row.allowed_senders }));

const idRow = z.object({ id: z.string() });

type KeyStore = Pick<
  MailStore,
  "callerOf" | "createKey" | "key" | "keys" | "changeKey" | "revokeKey"
>;

const changeValues = (id: string, change: KeyChange) => [
  id,
  change.name ?? null,
  change.provider ?? null,
  change.allowed_senders ?? null,
  change.limit?.recipients ?? null,
  change.limit?.per ?? null,
  change.expires_at !== undefined,
  change.expires_at ?? null,
  change.paused ?? null,
];

export function createPostgresKeys(database: Database): KeyStore {
  return {
    callerOf: (hash) =>
      readOne(database, callerRow, CALLER, [Buffer.from(hash)]),
    async createKey(key) {
      const [row] = await database.query(CREATE, [
        key.id,
        key.name,
        Buffer.from(key.hash),
        key.hint,
        key.provider,
        key.allowed_senders,
        key.limit.recipients,
        key.limit.per,
        key.expires_at,
      ]);
      return keyRow.parse(row);
    },
    key: (id) =>
      readOne(
        database,
        keyRow,
        `select ${COLUMNS} from mail.keys k where k.id = $1`,
        [id],
      ),
    keys: ({ limit, after }) =>
      readPage(
        database,
        {
          text: `select ${COLUMNS} from mail.keys k
                 where $1::pg_catalog.uuid is null or k.id < $1 order by k.id desc`,
          values: [after],
        },
        { schema: keyRow, limit, keyOf: (row) => row.id },
      ),
    changeKey: (id, change) =>
      readOne(database, keyRow, CHANGE, changeValues(id, change)),
    revokeKey: (id) =>
      database.transaction(async (sql) => {
        const key = await readOne(sql, keyRow, REVOKE, [id]);
        const canceled = await sql.query(CANCEL_WAITING, [id]);
        for (const row of canceled) {
          const messageId = idRow.parse(row).id;
          await appendEvents(sql, messageId, [{ type: EVENT_TYPE.canceled }]);
        }
        return key;
      }),
  };
}
