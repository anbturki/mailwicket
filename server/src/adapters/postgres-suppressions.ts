import type { MailStore } from "../application/mail-store";
import { SUPPRESSION_REASON, type SuppressionReason } from "../constants";
import type { Database, Query } from "./postgres-database";
import { readOne, readPage, suppressionRow } from "./postgres-rows";

const COLUMNS = "s.address, s.reason, s.message_id, s.created_at";

/** A complaint replaces any other reason, because it is the one that weighs most. */
const ADD = `
  insert into mail.suppressions as s (address, reason, message_id)
  values ($1, $2, $3)
  on conflict (address) do update set
    reason = excluded.reason, message_id = excluded.message_id
  where excluded.reason = '${SUPPRESSION_REASON.complaint}'
    and s.reason <> '${SUPPRESSION_REASON.complaint}'`;

export async function suppress(
  sql: Query,
  address: string,
  reason: SuppressionReason,
  messageId: string | null,
): Promise<void> {
  await sql.query(ADD, [address, reason, messageId]);
}

type SuppressionStore = Pick<
  MailStore,
  | "suppressedAmong"
  | "suppression"
  | "suppressions"
  | "addSuppression"
  | "removeSuppression"
>;

export function createPostgresSuppressions(
  database: Database,
): SuppressionStore {
  const suppression = (address: string) =>
    readOne(
      database,
      suppressionRow,
      `select ${COLUMNS} from mail.suppressions s where s.address = $1`,
      [address],
    );
  return {
    suppression,
    async suppressedAmong(addresses) {
      const rows = await database.query(
        "select s.address from mail.suppressions s where s.address = any($1::pg_catalog.text[])",
        [addresses],
      );
      return new Set(rows.map((row) => String(row.address)));
    },
    suppressions: ({ limit, after }) =>
      readPage(
        database,
        {
          text: `select ${COLUMNS} from mail.suppressions s
                 where $1::pg_catalog.text is null or s.address > $1 order by s.address`,
          values: [after],
        },
        { schema: suppressionRow, limit, keyOf: (row) => row.address },
      ),
    async addSuppression(address) {
      await suppress(database, address, SUPPRESSION_REASON.manual, null);
      const saved = await suppression(address);
      if (saved === null) throw new Error("the suppression was not kept");
      return saved;
    },
    async removeSuppression(address) {
      const rows = await database.query(
        "delete from mail.suppressions s where s.address = $1 returning 1",
        [address],
      );
      return rows.length > 0;
    },
  };
}
