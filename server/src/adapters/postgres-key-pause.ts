import { z } from "zod";
import type { KeyPaused } from "../application/mail-store";
import {
  BOUNCE_KIND,
  EVENT_TYPE,
  MESSAGE_STATUS,
  PAUSE_REASON,
  PAUSE_RULES,
  type PauseReason,
} from "../constants";
import type { Query } from "./postgres-database";
import { readOne } from "./postgres-rows";

/** Taken before a message's own row everywhere, so two outcomes never wait for each other. */
export async function lockKey(
  sql: Query,
  keyId: string,
): Promise<{ readonly isRevoked: boolean }> {
  const [row] = await sql.query(
    "select k.revoked_at is not null as is_revoked from mail.keys k where k.id = $1 for no key update",
    [keyId],
  );
  return { isRevoked: row?.is_revoked === true };
}

const HANDED_OVER = [
  MESSAGE_STATUS.sent,
  MESSAGE_STATUS.delayed,
  MESSAGE_STATUS.delivered,
  MESSAGE_STATUS.bounced,
  MESSAGE_STATUS.complained,
] as const;

const SHARES = `
  with recent as (
    select m.id, m.recipients from mail.messages m
    join mail.keys k on k.id = m.key_id
    where m.key_id = $1 and m.status = any($2::pg_catalog.text[])
      and m.created_at >= greatest(k.resumed_at,
        pg_catalog.now() - pg_catalog.make_interval(hours => $3))
  ), reported as (
    select distinct e.message_id, e.type, e.recipient
    from mail.events e join recent r on r.id = e.message_id
    where e.type = '${EVENT_TYPE.complained}'
       or (e.type = '${EVENT_TYPE.bounced}' and e.bounce_kind = '${BOUNCE_KIND.hard}')
  )
  select
    (select coalesce(pg_catalog.sum(r.recipients), 0) from recent r) as recipients,
    (select pg_catalog.count(*) from reported e where e.type = '${EVENT_TYPE.bounced}') as bounces,
    (select pg_catalog.count(*) from reported e where e.type = '${EVENT_TYPE.complained}') as complaints`;

const sharesRow = z.object({
  recipients: z.coerce.number(),
  bounces: z.coerce.number(),
  complaints: z.coerce.number(),
});

function reasonOf(shares: z.infer<typeof sharesRow>): PauseReason | null {
  const { recipients, bounces, complaints } = shares;
  const isOver = (count: number, rule: { share: number; minimum: number }) =>
    count >= rule.minimum && count >= rule.share * recipients;
  if (isOver(complaints, PAUSE_RULES.complaints))
    return PAUSE_REASON.complaints;
  if (isOver(bounces, PAUSE_RULES.bounces)) return PAUSE_REASON.bounces;
  return null;
}

/** Pauses a key once too much of what it sent bounced or was marked as spam: a key that was stolen, or a bad list. */
export async function pauseIfHarmful(
  sql: Query,
  keyId: string,
): Promise<KeyPaused | null> {
  const values = [keyId, HANDED_OVER, PAUSE_RULES.windowHours];
  const shares = await readOne(sql, sharesRow, SHARES, values);
  const reason = shares && reasonOf(shares);
  if (reason === null) return null;
  const paused = await sql.query(
    "update mail.keys k set paused = $2 where k.id = $1 and k.paused is null returning 1",
    [keyId, reason],
  );
  return paused.length === 0 ? null : { keyId, reason };
}
