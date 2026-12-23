import type { BounceKind, EventType } from "../constants";
import type { Query } from "./postgres-database";

export interface EventToAppend {
  readonly type: EventType;
  readonly recipient?: string | null;
  readonly bounceKind?: BounceKind | null;
  /** Now, when left out. */
  readonly occurredAt?: Date;
}

const APPEND = `
  insert into mail.events (id, message_id, type, recipient, bounce_kind, occurred_at)
  select e.id, $1, e.type, e.recipient, e.bounce_kind,
         coalesce(e.occurred_at, pg_catalog.now())
  from unnest($2::pg_catalog.uuid[], $3::pg_catalog.text[], $4::pg_catalog.text[],
              $5::pg_catalog.text[], $6::pg_catalog.timestamptz[])
    as e (id, type, recipient, bounce_kind, occurred_at)`;

export async function appendEvents(
  sql: Query,
  messageId: string,
  events: readonly EventToAppend[],
): Promise<void> {
  if (events.length === 0) return;
  await sql.query(APPEND, [
    messageId,
    events.map(() => Bun.randomUUIDv7()),
    events.map(({ type }) => type),
    events.map(({ recipient }) => recipient ?? null),
    events.map(({ bounceKind }) => bounceKind ?? null),
    events.map(({ occurredAt }) => occurredAt ?? null),
  ]);
}
