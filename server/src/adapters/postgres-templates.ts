import type { MailStore } from "../application/mail-store";
import type { Database } from "./postgres-database";
import { readOne, readPage, templateRow } from "./postgres-rows";

const COLUMNS =
  "t.name, t.version, t.subject, t.text, t.html, t.variables, t.created_at";

/** Two versions saved at once get two numbers. */
const LOCK =
  "select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mail.template.' || $1, 0))";

const SAVE = `
  insert into mail.templates as t (name, version, subject, text, html, variables)
  select $1, coalesce(pg_catalog.max(o.version), 0) + 1, $2, $3, $4, $5
  from mail.templates o where o.name = $1
  returning ${COLUMNS}`;

type TemplateStore = Pick<
  MailStore,
  "saveTemplate" | "template" | "templates" | "deleteTemplate"
>;

export function createPostgresTemplates(database: Database): TemplateStore {
  return {
    saveTemplate: (name, { subject, text, html, variables }) =>
      database.transaction(async (sql) => {
        await sql.query(LOCK, [name]);
        const [row] = await sql.query(SAVE, [
          name,
          subject,
          text,
          html ?? null,
          JSON.stringify(variables ?? []),
        ]);
        return templateRow.parse(row);
      }),
    template: (name, version) =>
      readOne(
        database,
        templateRow,
        `select ${COLUMNS} from mail.templates t
         where t.name = $1 and ($2::pg_catalog.int4 is null or t.version = $2)
         order by t.version desc limit 1`,
        [name, version],
      ),
    templates: ({ limit, after }) =>
      readPage(
        database,
        {
          text: `select distinct on (t.name) ${COLUMNS} from mail.templates t
                 where $1::pg_catalog.text is null or t.name > $1
                 order by t.name, t.version desc`,
          values: [after],
        },
        { schema: templateRow, limit, keyOf: (row) => row.name },
      ),
    async deleteTemplate(name) {
      const rows = await database.query(
        "delete from mail.templates t where t.name = $1 returning 1",
        [name],
      );
      return rows.length > 0;
    },
  };
}
