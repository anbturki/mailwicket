import type { MailStore } from "../application/mail-store";
import { EVENT_TYPE, MESSAGE_STATUS } from "../constants";
import type { Database } from "./postgres-database";
import { createPostgresDeliveries } from "./postgres-deliveries";
import { appendEvents } from "./postgres-events";
import { createPostgresFeedback } from "./postgres-feedback";
import { createPostgresKeys } from "./postgres-keys";
import { createPostgresMessages } from "./postgres-messages";
import { createPostgresProviders } from "./postgres-providers";
import { createPostgresSuppressions } from "./postgres-suppressions";
import { createPostgresTemplates } from "./postgres-templates";

const PURGE_BATCH = 1_000;

const PURGE_MESSAGES = `
  delete from mail.messages m where m.id in (
    select o.id from mail.messages o
    where o.created_at < pg_catalog.now() - pg_catalog.make_interval(days => $1)
      and coalesce(o.sent_at, o.created_at) < pg_catalog.now() - pg_catalog.make_interval(days => $1)
      and o.status not in ('${MESSAGE_STATUS.queued}', '${MESSAGE_STATUS.sending}')
    limit ${PURGE_BATCH}
  ) returning 1`;

/** Longer than a notification is accepted for, so none can be played back. */
const PURGE_NOTICES = `
  delete from mail.notices n
  where n.received_at < pg_catalog.now() - pg_catalog.make_interval(days => 1)`;

/** An attempt lost in a crash, whose key was revoked meanwhile, is not tried again. */
const CANCEL_LOST = `
  update mail.messages m
  set status = '${MESSAGE_STATUS.canceled}', claim = null, next_attempt_at = null,
      sealed_content = null
  from mail.keys k
  where k.id = m.key_id and k.revoked_at is not null
    and m.status = '${MESSAGE_STATUS.sending}' and m.next_attempt_at < pg_catalog.now()
  returning m.id`;

export function createPostgresMailStore(
  database: Database,
  settings: { readonly autoPause: boolean },
): MailStore {
  return {
    ...createPostgresProviders(database),
    ...createPostgresKeys(database),
    ...createPostgresTemplates(database),
    ...createPostgresMessages(database),
    ...createPostgresDeliveries(database, settings),
    ...createPostgresFeedback(database, settings),
    ...createPostgresSuppressions(database),
    isReady: () =>
      database.query("select 1").then(
        () => true,
        () => false,
      ),
    async purge(retentionDays) {
      await database.query(PURGE_NOTICES);
      await database.transaction(async (sql) => {
        for (const { id } of await sql.query(CANCEL_LOST)) {
          await appendEvents(sql, String(id), [{ type: EVENT_TYPE.canceled }]);
        }
      });
      let total = 0;
      let deleted: number;
      do {
        const rows = await database.query(PURGE_MESSAGES, [retentionDays]);
        deleted = rows.length;
        total += deleted;
      } while (deleted === PURGE_BATCH);
      return total;
    },
  };
}
