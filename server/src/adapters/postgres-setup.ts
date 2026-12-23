import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DATABASE_SCHEMA } from "../constants";
import type { Database, Query } from "./postgres-database";

/** Held to the end of the transaction, so servers starting together apply each step once. */
const LOCK = `select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('${DATABASE_SCHEMA}.setup', 0))`;
const LEDGER = `"${DATABASE_SCHEMA}"."migrations"`;
const SQL_FILE = /^\d{4}_[a-z0-9_-]+\.sql$/;

const loginSchema = z.object({
  is_superuser: z.boolean(),
  schema_owner: z.string().nullable(),
  login: z.string(),
});

async function loginOf(sql: Query) {
  const [row] = await sql.query(
    `select r.rolsuper as is_superuser, r.rolname::pg_catalog.text as login,
       (select pg_catalog.pg_get_userbyid(n.nspowner)::pg_catalog.text
          from pg_catalog.pg_namespace n
         where n.nspname operator(pg_catalog.=) $1) as schema_owner
     from pg_catalog.pg_roles r
     where r.rolname operator(pg_catalog.=) current_user`,
    [DATABASE_SCHEMA],
  );
  return loginSchema.parse(row);
}

/** Another login that can put a table here could have the set-up run its code, as this login. */
const OUTSIDERS = `
  select pg_catalog.count(*)::pg_catalog.int4 as outsiders from (
    select 1 from pg_catalog.pg_namespace n
      cross join lateral pg_catalog.aclexplode(n.nspacl) a
      where n.nspname operator(pg_catalog.=) $1
        and a.privilege_type operator(pg_catalog.=) 'CREATE'
        and a.grantee operator(pg_catalog.<>) n.nspowner
    union all
    select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) c.relnamespace
      where n.nspname operator(pg_catalog.=) $1
        and c.relowner operator(pg_catalog.<>) n.nspowner
    union all
    select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) c.relnamespace
      cross join lateral pg_catalog.aclexplode(c.relacl) a
      where n.nspname operator(pg_catalog.=) $1
        and a.privilege_type operator(pg_catalog.=) 'TRIGGER'
        and a.grantee operator(pg_catalog.<>) c.relowner
    union all
    select 1 from pg_catalog.pg_trigger t
      join pg_catalog.pg_class c on c.oid operator(pg_catalog.=) t.tgrelid
      join pg_catalog.pg_namespace n on n.oid operator(pg_catalog.=) c.relnamespace
      where n.nspname operator(pg_catalog.=) $1 and not t.tgisinternal
  ) found`;

async function refuseOutsiders(sql: Query): Promise<void> {
  const [row] = await sql.query(OUTSIDERS, [DATABASE_SCHEMA]);
  if (row?.outsiders === 0) return;
  throw new Error(
    `the schema "${DATABASE_SCHEMA}" holds a trigger or something another login owns, or lets another login add them: this server must have it alone`,
  );
}

async function applyMissing(sql: Query, folder: string): Promise<void> {
  const rows = await sql.query(`select "name" from ${LEDGER}`);
  const applied = new Set(rows.map((row) => row.name));
  const names = (await readdir(folder)).filter((name) => SQL_FILE.test(name));
  for (const name of names.sort()) {
    if (applied.has(name)) continue;
    await sql.query(await readFile(join(folder, name), "utf8"));
    await sql.query(`insert into ${LEDGER} ("name") values ($1)`, [name]);
  }
}

/** Makes or updates the server's own tables, all in one transaction. Safe to repeat. */
export function setUpDatabase(
  database: Database,
  folder: string,
): Promise<{ readonly isSuperuser: boolean }> {
  return database.transaction(async (sql) => {
    await sql.query(LOCK);
    const { login, schema_owner, is_superuser } = await loginOf(sql);
    if (schema_owner === null) {
      await sql.query(`create schema "${DATABASE_SCHEMA}"`);
    }
    if (schema_owner !== null && schema_owner !== login) {
      throw new Error(
        `the schema "${DATABASE_SCHEMA}" belongs to "${schema_owner}", not to this login`,
      );
    }
    await refuseOutsiders(sql);
    await sql.query(
      `create table if not exists ${LEDGER} (
         "name" pg_catalog.text primary key,
         "applied_at" pg_catalog.timestamptz not null default pg_catalog.now()
       )`,
    );
    await applyMissing(sql, folder);
    await refuseOutsiders(sql);
    return { isSuperuser: is_superuser };
  });
}
