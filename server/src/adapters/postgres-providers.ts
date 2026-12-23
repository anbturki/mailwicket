import type { MailStore } from "../application/mail-store";
import { type Database, isRefusedByConstraint } from "./postgres-database";
import { providerRow, readOne, readPage } from "./postgres-rows";

const COLUMNS =
  "p.name, p.settings, p.sealed_secret, p.created_at, p.updated_at";

const SAVE = `
  insert into mail.providers as p (name, kind, settings, sealed_secret)
  values ($1, $2, $3, $4)
  on conflict (name) do update set
    kind = excluded.kind, settings = excluded.settings,
    sealed_secret = excluded.sealed_secret, updated_at = pg_catalog.now()
  returning ${COLUMNS}`;

type ProviderStore = Pick<
  MailStore,
  "saveProvider" | "provider" | "providers" | "deleteProvider"
>;

export function createPostgresProviders(database: Database): ProviderStore {
  return {
    async saveProvider({ name, settings, sealed_secret }) {
      const values = [
        name,
        settings.kind,
        JSON.stringify(settings),
        sealed_secret,
      ];
      const [row] = await database.query(SAVE, values);
      return providerRow.parse(row);
    },
    provider: (name) =>
      readOne(
        database,
        providerRow,
        `select ${COLUMNS} from mail.providers p where p.name = $1`,
        [name],
      ),
    providers: ({ limit, after }) =>
      readPage(
        database,
        {
          text: `select ${COLUMNS} from mail.providers p
                 where $1::pg_catalog.text is null or p.name > $1 order by p.name`,
          values: [after],
        },
        { schema: providerRow, limit, keyOf: (row) => row.name },
      ),
    async deleteProvider(name) {
      try {
        const rows = await database.query(
          "delete from mail.providers p where p.name = $1 returning 1",
          [name],
        );
        return rows.length === 0 ? "missing" : "deleted";
      } catch (error) {
        if (isRefusedByConstraint(error)) return "in_use";
        throw error;
      }
    },
  };
}
