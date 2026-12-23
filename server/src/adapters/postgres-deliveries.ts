import { z } from "zod";
import { comparable, compareAddresses } from "../application/addresses";
import type { RefusedRecipient } from "../application/mail-sender";
import type { ClaimedMessage, MailStore } from "../application/mail-store";
import {
  BOUNCE_KIND,
  EVENT_TYPE,
  MESSAGE_STATUS,
  SEND_FAILURE,
  SUPPRESSION_REASON,
} from "../constants";
import type { Database, Query } from "./postgres-database";
import { appendEvents, type EventToAppend } from "./postgres-events";
import { lockKey, pauseIfHarmful } from "./postgres-key-pause";
import { providerRow } from "./postgres-rows";
import { suppress } from "./postgres-suppressions";

/**
 * Each claim gets an id of its own, so an attempt that ran past its time
 * cannot record over the next one. A key's place counts what it has running,
 * so keys take turns however long one's queue is.
 */
const CLAIM = `
  with waiting as (
    select d.id, k.provider, d.next_attempt_at, d.place + (
      select pg_catalog.count(*) from pg_catalog.unnest($3::pg_catalog.uuid[]) r (id)
      where r.id = k.id
    ) as place
    from mail.keys k cross join lateral (
      select o.id, o.next_attempt_at,
        pg_catalog.row_number() over (order by o.next_attempt_at) as place
      from mail.messages o
      where o.key_id = k.id and o.next_attempt_at <= pg_catalog.now()
        and o.status in ('${MESSAGE_STATUS.queued}', '${MESSAGE_STATUS.sending}')
        and o.id <> all($6::pg_catalog.uuid[])
      order by o.next_attempt_at limit $1
    ) d
    where k.paused is null and k.revoked_at is null
  ), allowed as (
    select w.id, w.place, w.next_attempt_at,
      pg_catalog.row_number() over (
        partition by w.provider order by w.place, w.next_attempt_at
      ) + (
        select pg_catalog.count(*) from pg_catalog.unnest($4::pg_catalog.text[]) r (name)
        where r.name = w.provider
      ) as provider_place
    from waiting w
  )
  update mail.messages m
  set status = '${MESSAGE_STATUS.sending}', claim = pg_catalog.gen_random_uuid(),
      attempts = m.attempts + 1, provider = p.name,
      next_attempt_at = pg_catalog.now() + pg_catalog.make_interval(secs => $2 / 1000.0)
  from mail.keys k join mail.providers p on p.name = k.provider
  where k.id = m.key_id and m.id in (
    select d.id from mail.messages d
    where d.next_attempt_at <= pg_catalog.now() and d.id = any(array(
      select a.id from allowed a where a.provider_place <= $5
      order by a.place, a.next_attempt_at limit $1
    ))
    for update of d skip locked
  )
  returning m.id, m.claim, m.key_id, m.attempts, m.unconfirmed, m.sender, m."to", m.cc, m.bcc,
    m.subject, m.sealed_content, p.name, p.settings, p.sealed_secret,
    p.created_at, p.updated_at`;

const claimedRow = z.object({
  id: z.string(),
  claim: z.string(),
  key_id: z.string(),
  attempts: z.number(),
  unconfirmed: z.number(),
  sender: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  sealed_content: z.string().nullable(),
});

function claimedOf(row: Record<string, unknown>): ClaimedMessage {
  const { key_id, sealed_content, ...message } = claimedRow.parse(row);
  return {
    ...message,
    keyId: key_id,
    sealedContent: sealed_content,
    provider: providerRow.parse(row),
  };
}

/** The provider's feedback may have come first: it has set `sent_at` and a later status, which stay. */
const SENT = `
  update mail.messages m
  set status = case when b.sent_at is null then '${MESSAGE_STATUS.sent}' else b.status end,
      sent_at = coalesce(b.sent_at, pg_catalog.now()),
      provider_message_id = coalesce(b.provider_message_id, $3),
      claim = null, next_attempt_at = null, sealed_content = null, last_failure = null
  from mail.messages b
  where m.id = $1 and m.claim = $2 and b.id = m.id
  returning b.sent_at is null as is_first`;

const WAIT = `
  update mail.messages m
  set status = '${MESSAGE_STATUS.queued}', claim = null, last_failure = $3,
      unconfirmed = m.unconfirmed + case when $3 = '${SEND_FAILURE.unconfirmed}' then 1 else 0 end,
      next_attempt_at = pg_catalog.now() + pg_catalog.make_interval(secs => $4 / 1000.0)
  where m.id = $1 and m.claim = $2 and m.sent_at is null
  returning 1`;

/** Nothing is recorded over feedback that proves the provider took the message. */
const END = `
  update mail.messages m
  set status = $3, last_failure = $4, claim = null, next_attempt_at = null,
      sealed_content = null
  where m.id = $1 and m.claim = $2 and m.sent_at is null
  returning 1`;

const bouncesOf = (
  refused: readonly RefusedRecipient[],
): readonly EventToAppend[] =>
  refused.map(({ address, bounceKind }) => ({
    type: EVENT_TYPE.bounced,
    recipient: address,
    bounceKind,
  }));

const skippedOf = (skipped: readonly string[]): readonly EventToAppend[] =>
  skipped.map((recipient) => ({ type: EVENT_TYPE.suppressed, recipient }));

/** How a message ends without being sent. One that would have been tried again ends because its key was revoked. */
function endingOf(
  refused: readonly RefusedRecipient[],
  isCanceled: boolean,
): readonly EventToAppend[] {
  if (isCanceled) return [{ type: EVENT_TYPE.canceled }];
  if (refused.length > 0) return bouncesOf(refused);
  return [{ type: EVENT_TYPE.failed }];
}

async function suppressMissing(
  sql: Query,
  messageId: string,
  refused: readonly RefusedRecipient[],
): Promise<boolean> {
  const missing = refused.filter(
    ({ bounceKind }) => bounceKind === BOUNCE_KIND.hard,
  );
  const inOrder = missing.toSorted((a, b) =>
    compareAddresses(a.address, b.address),
  );
  for (const { address } of inOrder) {
    const reason = SUPPRESSION_REASON.hardBounce;
    await suppress(sql, comparable(address), reason, messageId);
  }
  return missing.length > 0;
}

type DeliveryStore = Pick<
  MailStore,
  "claimDue" | "recordSent" | "recordFailure" | "recordSuppressed"
>;

export function createPostgresDeliveries(
  database: Database,
  { autoPause }: { readonly autoPause: boolean },
): DeliveryStore {
  const pauseAfter = (sql: Query, keyId: string, hasBounced: boolean) =>
    autoPause && hasBounced ? pauseIfHarmful(sql, keyId) : null;

  return {
    async claimDue({ limit, holdMs, perProvider, running }) {
      const rows = await database.query(CLAIM, [
        limit,
        holdMs,
        running.map(({ keyId }) => keyId),
        running.map(({ provider }) => provider.name),
        perProvider,
        running.map(({ id }) => id),
      ]);
      return rows.map(claimedOf);
    },
    recordSent: ({ id, claim, keyId }, receipt, skipped) =>
      database.transaction(async (sql) => {
        await lockKey(sql, keyId);
        const values = [id, claim, receipt.providerMessageId];
        const [row] = await sql.query(SENT, values);
        if (row === undefined) return null;
        const sent: readonly EventToAppend[] =
          row.is_first === true ? [{ type: EVENT_TYPE.sent }] : [];
        const refused = bouncesOf(receipt.refused);
        await appendEvents(sql, id, [
          ...sent,
          ...skippedOf(skipped),
          ...refused,
        ]);
        const hasBounced = await suppressMissing(sql, id, receipt.refused);
        return pauseAfter(sql, keyId, hasBounced);
      }),
    recordFailure: ({ id, claim, keyId }, { failure, refused, retryInMs }) =>
      database.transaction(async (sql) => {
        const { isRevoked } = await lockKey(sql, keyId);
        if (retryInMs !== null && !isRevoked) {
          await sql.query(WAIT, [id, claim, failure, retryInMs]);
          return null;
        }
        const events = endingOf(refused, retryInMs !== null);
        const status = events[0]?.type ?? EVENT_TYPE.failed;
        const ended = await sql.query(END, [id, claim, status, failure]);
        if (ended.length === 0) return null;
        await appendEvents(sql, id, events);
        const hasBounced = await suppressMissing(sql, id, refused);
        return pauseAfter(sql, keyId, hasBounced);
      }),
    recordSuppressed: ({ id, claim }, skipped) =>
      database.transaction(async (sql) => {
        const values = [id, claim, MESSAGE_STATUS.suppressed, null];
        const ended = await sql.query(END, values);
        if (ended.length > 0) await appendEvents(sql, id, skippedOf(skipped));
      }),
  };
}
