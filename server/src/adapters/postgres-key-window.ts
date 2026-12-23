/** Where the current hour or day of a key `k` began, in UTC. */
const WINDOW_START =
  "pg_catalog.date_trunc(k.limit_per, pg_catalog.now(), 'UTC')";

export const CURRENT_USED = `case when k.window_started_at < ${WINDOW_START} then 0 else k.used end`;
/** Never moves back: a transaction that waited for the row may hold an older clock. */
export const CURRENT_START = `greatest(k.window_started_at, ${WINDOW_START})`;
export const SECONDS_LEFT = `pg_catalog.ceil(extract(epoch from
  ${WINDOW_START} + ('1 ' || k.limit_per)::pg_catalog.interval - pg_catalog.now()))::pg_catalog.int4`;
