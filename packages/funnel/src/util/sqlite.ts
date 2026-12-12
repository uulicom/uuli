// Reads a SQLite database the only safe way: copy it (with its WAL and
// journal, which hold the newest rows) into a fresh temp folder, query the
// copy read-only, and delete the copy in a finally. A refused copy is how we
// learn the user has not allowed access. The copying and the queries live in
// @uuli/platform, the same on every system.
import { queryRows, withCopy, type CopyResult, type Row } from '@uuli/platform';

export { withCopy, type CopyResult, type Row };

/** Rows as objects, or null when the query fails (a missing table, a locked file). */
export async function queryJson(db: string, sql: string, timeoutMs = 30_000) {
  const r = await queryRows(db, sql, { timeoutMs });
  return r.ok ? r.rows : null;
}

/** Copy, query, delete. `rows` is null when the query failed on a good copy. */
export async function queryCopy(source: string, sql: string): Promise<CopyResult<Row[] | null>> {
  return withCopy(source, (copy) => queryJson(copy, sql));
}

/** Seconds between 1970-01-01 and 2001-01-01 (Apple's Core Data epoch). */
export const APPLE_EPOCH_OFFSET = 978_307_200;
