// Reading SQLite databases other apps own, the same way on every system: with
// Node's own SQLite (`node:sqlite`), read-only, never the `sqlite3` program.
//
// Each query runs in its own short-lived Node process, so a slow query never
// stalls the app's server, and a query past its time limit is killed. A worker
// thread could not be stopped: SQLite in node:sqlite has no interrupt, and the
// app could not exit until the query ended on its own.
// Values come back as the `sqlite3` CLI prints them: `queryRows` as `sqlite3 -json`,
// `queryText` as its list mode, so every reader parses the same rows.
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deserialize } from 'node:v8';

export type Row = Record<string, unknown>;

/** Rows, or the error SQLite gave (a missing table, "unable to open database file"). */
export type QueryResult<R> = { ok: true; rows: R[] } | { ok: false; error: string };

export interface QueryOptions {
  timeoutMs?: number;
}

/** True for the errors macOS privacy (TCC) and plain permissions raise. */
export function isDenied(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'EPERM' || code === 'EACCES';
}

// Plain JavaScript run as the child's whole program: it is a string so it needs no file of its
// own beside the bundled app. The query arrives as JSON on stdin (no length limit, no quoting);
// the answer leaves in V8's serialized form on stdout, so BigInts and byte arrays cross back to
// the caller unchanged.
const CHILD = `
const { DatabaseSync } = require('node:sqlite');
const { serialize } = require('node:v8');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  let db;
  let answer;
  try {
    const { path, sql, arrays } = JSON.parse(input);
    db = new DatabaseSync(path, { readOnly: true, readBigInts: true });
    const statement = db.prepare(sql);
    statement.setReturnArrays(arrays);
    answer = { ok: true, rows: statement.all() };
  } catch (e) {
    answer = { ok: false, error: String((e && e.message) || e) };
  } finally {
    try { if (db) db.close(); } catch {}
  }
  process.stdout.write(serialize(answer));
});
`;

/** How long a killed query may take to end before its caller is answered regardless. */
const KILL_GRACE_MS = 5_000;

function inChild(
  path: string,
  sql: string,
  arrays: boolean,
  opts: QueryOptions
): Promise<QueryResult<unknown>> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: QueryResult<unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    // The app's own NODE_OPTIONS (a debugger, a loader) is meant for the app, not this script:
    // a debugger flag would stall every query.
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const child = spawn(process.execPath, ['--no-warnings', '--input-type=commonjs', '-e', CHILD], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    const out: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
    // A query past its limit is killed, and answers once the child has ended: until then it holds
    // the database open, and on Windows a copy still open cannot be deleted (`withCopy`). Should
    // the child outlive the kill (stuck in the system), the answer comes anyway after a grace.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      setTimeout(() => done({ ok: false, error: 'timed out' }), KILL_GRACE_MS).unref();
    }, opts.timeoutMs ?? 30_000);
    child.once('error', (e) => done({ ok: false, error: e.message }));
    child.once('close', (code) => {
      if (timedOut) return done({ ok: false, error: 'timed out' });
      let answer: QueryResult<unknown>;
      try {
        // The bytes come from the script above, which writes only a QueryResult.
        answer = deserialize(Buffer.concat(out)) as QueryResult<unknown>;
      } catch {
        // No answer: the child died before it could write one (out of memory, killed).
        answer = { ok: false, error: stderr.trim().split('\n')[0] || `stopped with code ${code}` };
      }
      done(answer);
    });
    // A child that dies before reading its stdin makes the write fail; 'close' reports it.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ path, sql, arrays }));
  });
}

/** Bytes as `sqlite3` printed them: UTF-8 text, with a replacement character for a broken byte. */
const blobText = (b: Uint8Array) =>
  Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8');

/**
 * A REAL as SQLite turns it into text (`%!.15g`): 15 significant digits, trailing zeros
 * dropped, always a digit after the point, an exponent below 1e-4 or from 1e15.
 */
export function realText(r: number): string {
  if (!Number.isFinite(r)) return Number.isNaN(r) ? '' : r > 0 ? 'Inf' : '-Inf';
  const [mantissa, e] = r.toExponential(14).split('e');
  const exp = Number(e);
  const trim = (s: string) => {
    const t = s.replace(/0+$/, '');
    return t.endsWith('.') ? `${t}0` : t;
  };
  if (exp < -4 || exp >= 15) {
    const digits = String(Math.abs(exp)).padStart(2, '0');
    return `${trim(mantissa)}e${exp < 0 ? '-' : '+'}${digits}`;
  }
  const fixed = r.toFixed(14 - exp);
  return fixed.includes('.') ? trim(fixed) : `${fixed}.0`;
}

/** One value as `sqlite3 -json` gave it, once parsed: numbers, strings and null. */
function jsonValue(v: unknown): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Uint8Array) return blobText(v);
  return v;
}

/** One value as `sqlite3` list mode printed it: NULL is empty, numbers as SQLite writes them. */
function listValue(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return realText(v);
  if (v instanceof Uint8Array) return blobText(v);
  return String(v);
}

/** Rows as objects, valued as `sqlite3 -json` gave them. */
export async function queryRows(
  path: string,
  sql: string,
  opts: QueryOptions = {}
): Promise<QueryResult<Row>> {
  const r = await inChild(path, sql, false, opts);
  if (!r.ok) return r;
  const rows = (r.rows as Row[]).map((row) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k, jsonValue(v)]))
  );
  return { ok: true, rows };
}

/** Rows as arrays of text, as `sqlite3` list mode printed each value. */
export async function queryText(
  path: string,
  sql: string,
  opts: QueryOptions = {}
): Promise<QueryResult<string[]>> {
  const r = await inChild(path, sql, true, opts);
  if (!r.ok) return r;
  return { ok: true, rows: (r.rows as unknown[][]).map((row) => row.map(listValue)) };
}

export type CopyResult<T> =
  { ok: true; value: T } | { ok: false; reason: 'denied' | 'missing' | 'other' };

/**
 * Reads a database the only safe way: copies it (with its WAL and journal, which hold the
 * newest rows) into a fresh temp folder, runs `fn` on the copy, and always deletes it. A refused
 * copy is how Uuli learns the user has not allowed access.
 */
export async function withCopy<T>(
  source: string,
  fn: (copy: string) => Promise<T>
): Promise<CopyResult<T>> {
  const dir = await mkdtemp(join(tmpdir(), 'uuli-db-'));
  try {
    const target = join(dir, 'copy.db');
    try {
      await copyFile(source, target);
    } catch (err) {
      if (isDenied(err)) return { ok: false, reason: 'denied' };
      const code = (err as NodeJS.ErrnoException).code;
      return { ok: false, reason: code === 'ENOENT' ? 'missing' : 'other' };
    }
    for (const suffix of ['-wal', '-journal']) {
      await copyFile(source + suffix, target + suffix).catch(() => {});
    }
    return { ok: true, value: await fn(target) };
  } finally {
    // Every query on the copy has ended by now, a timed-out one included (`inChild`), so Windows
    // lets the copy go. One it still will not delete (a child that outlived its kill) is left
    // rather than turning a finished read into a failure.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
