import { Pool, type PoolConfig } from "pg";
import { LOOPBACK_HOSTS } from "../constants";
import { PRODUCT_NAME } from "../product";

export interface DatabaseSettings {
  /** `postgres://user:password@host:port/database`. */
  readonly url: string;
  readonly poolSize: number;
  readonly connectTimeoutMs: number;
  readonly statementTimeoutMs: number;
  /** The CA the server is verified against; `null` uses the system's roots. */
  readonly ca: string | null;
  /** Hosts reached without TLS besides loopback, for a private network only. */
  readonly plaintextHosts: readonly string[];
  readonly onError: (error: Error) => void;
}

export interface Query {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<readonly Record<string, unknown>[]>;
}

export interface Database extends Query {
  transaction<T>(work: (sql: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const DEFAULT_PORT = 5432;
/** Postgres ends a slow query itself; this much later the connection is taken for dead. */
const SILENCE_MARGIN_MS = 5_000;
const POSTGRES_PROTOCOLS: readonly string[] = ["postgres:", "postgresql:"];

/** Every connection, set-up included, looks names up in the system catalogue alone, so nothing planted in `public` can answer to a name used here. */
const SEARCH_PATH = "-c search_path=pg_catalog,pg_temp";

function tlsOf(host: string, settings: DatabaseSettings): PoolConfig["ssl"] {
  const isPlaintext =
    LOOPBACK_HOSTS.includes(host) || settings.plaintextHosts.includes(host);
  if (isPlaintext) return false;
  return {
    rejectUnauthorized: true,
    servername: host,
    ca: settings.ca ?? undefined,
  };
}

/** The URL's query is not read: `sslmode` in it could turn verification off without a word. */
function connectionOf(settings: DatabaseSettings): PoolConfig {
  const url = URL.parse(settings.url);
  if (url === null || !POSTGRES_PROTOCOLS.includes(url.protocol)) {
    throw new Error("the database URL is not a valid postgres:// URL");
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port === "" ? DEFAULT_PORT : Number(url.port),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: tlsOf(url.hostname, settings),
    options: SEARCH_PATH,
  };
}

export function createDatabase(settings: DatabaseSettings): Database {
  const pool = new Pool({
    ...connectionOf(settings),
    max: settings.poolSize,
    connectionTimeoutMillis: settings.connectTimeoutMs,
    statement_timeout: settings.statementTimeoutMs,
    query_timeout: settings.statementTimeoutMs + SILENCE_MARGIN_MS,
    application_name: PRODUCT_NAME,
  });
  pool.on("error", settings.onError);
  /** The pool listens only to idle connections, and an error nobody listens to ends the process. Queries on a lost connection fail by themselves. */
  pool.on("connect", (client) => client.on("error", () => {}));

  return {
    query: async (text, values = []) =>
      (await pool.query(text, [...values])).rows,
    async transaction(work) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("begin isolation level read committed");
        const result = await work({
          query: async (text, values = []) =>
            (await client.query(text, [...values])).rows,
        });
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback").catch((failed: Error) => {
          broken = failed;
        });
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** `foreign_key_violation` and `check_violation`. */
const CONSTRAINT_CODES: readonly unknown[] = ["23503", "23514"];

export const isRefusedByConstraint = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  CONSTRAINT_CODES.includes(error.code);
