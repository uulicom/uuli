// The Postgres server Uuli runs beside itself
// (docs/decisions/2026-12-04_uuli-runs-its-own-postgres.md).
//
// - It listens on a Unix socket in a folder only this user can open, and on no TCP port, so no
//   other account and no other machine can reach it, and it needs no password: the server checks
//   the operating system's account on the other end of the socket (`peer`).
// - It runs under a small watchdog (plain Node, the same Node that runs Uuli). The watchdog stops
//   Postgres cleanly the moment Uuli's end of its pipe closes, so Postgres never outlives Uuli, even
//   when Uuli is killed outright.
// - A server already running on the same data folder (an earlier Uuli that is still shutting down,
//   a second development server) is joined rather than fought: `owned` says which it was.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, chmodSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { run, startSupervised, type Supervised } from '@uuli/platform';
import pg from 'pg';
import { binaries, POSTGRES_MAJOR } from './paths.ts';
import { textLocale } from './locale.ts';

/** The database Uuli keeps its memory in, inside the cluster. */
export const DATABASE = 'uuli';

export interface ServerOptions {
  /** The cluster's folder (initialised on first start). */
  dataDir: string;
  /** The folder for the socket: short, and only this user's. */
  socketDir: string;
  /** Where the server's own messages go (one line at a time). */
  log?: (line: string) => void;
  /** The database to connect to, made if missing (`uuli` by default). */
  database?: string;
}

export interface PgServer {
  socketDir: string;
  user: string;
  database: string;
  /** True when this process started the server, false when it joined one already running. */
  owned: boolean;
  /** Stops the server when this process started it; a joined server is left running. */
  stop(): Promise<void>;
  /** Resolves when the server stops, for any reason. */
  exited: Promise<number | null>;
}

/** The settings every start passes, so behaviour never depends on the machine's own defaults. */
function settings(socketDir: string): string[] {
  const s: Record<string, string> = {
    listen_addresses: '',
    unix_socket_directories: socketDir,
    unix_socket_permissions: '0700',
    // PGlite's session settings, so the same SQL answers the same way on both engines.
    TimeZone: 'UTC',
    log_timezone: 'UTC',
    DateStyle: 'ISO, MDY',
    default_text_search_config: 'pg_catalog.english',
    // One app, a handful of connections.
    max_connections: '20',
    shared_buffers: '128MB',
    // Everything to stderr, which the watchdog hands to Uuli's log; only what matters.
    logging_collector: 'off',
    log_destination: 'stderr',
    log_min_messages: 'warning',
    log_line_prefix: '',
    // The user's data: every commit on disk before it is acknowledged.
    fsync: 'on',
    synchronous_commit: 'on',
    full_page_writes: 'on'
  };
  return Object.entries(s).flatMap(([k, v]) => ['-c', `${k}=${v}`]);
}

/** Creates the cluster once, into a side folder that is renamed into place only when complete. */
async function initialise(dataDir: string, user: string, log: (l: string) => void): Promise<void> {
  if (existsSync(join(dataDir, 'PG_VERSION'))) return;
  const partial = `${dataDir}.initialising`;
  rmSync(partial, { recursive: true, force: true });
  const { initdb } = binaries();
  log(`initialising a new Postgres cluster in ${dataDir}`);
  const r = await run(
    initdb,
    [
      '-D',
      partial,
      '-U',
      user,
      '--auth-local=peer',
      '--auth-host=reject',
      '--encoding=UTF8',
      // PGlite's own locale, exactly: byte order for sorting (C) and UTF-8 letters, case and word
      // breaks (C.UTF-8, or on a macOS without it the same table by another name: `textLocale`),
      // so text search splits "build" from curly quotes the same way on both engines.
      '--locale-provider=libc',
      '--locale=C',
      `--lc-ctype=${textLocale()}`
    ],
    { timeoutMs: 120_000 }
  );
  if (!r.ok) throw new Error(`initdb failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  rmSync(dataDir, { recursive: true, force: true });
  renameSync(partial, dataDir);
}

/** The major version of a cluster's files. */
function clusterMajor(dataDir: string): number {
  return Number(readFileSync(join(dataDir, 'PG_VERSION'), 'utf8').trim());
}

/** Connects once and runs `fn`; null when no server answers on the socket. */
async function tryConnect<T>(
  socketDir: string,
  user: string,
  database: string,
  fn: (c: pg.Client) => Promise<T>
): Promise<T | null> {
  const c = new pg.Client({ host: socketDir, user, database, connectionTimeoutMillis: 2000 });
  try {
    await c.connect();
    return await fn(c);
  } catch {
    return null;
  } finally {
    await c.end().catch(() => {});
  }
}

/** Waits until the server answers, or it exits, or the time runs out. */
async function ready(
  socketDir: string,
  user: string,
  exited: Promise<number | null> | null,
  ms: number
): Promise<void> {
  let gone = false;
  void exited?.then(() => (gone = true));
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (gone) throw new Error('Postgres stopped while starting; see the log above');
    if (await tryConnect(socketDir, user, 'postgres', async () => true)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Postgres did not answer within ${ms / 1000} s`);
}

/** The process id in a cluster's lock file, when one is there and that process is alive. */
function runningPid(dataDir: string): number | null {
  const file = join(dataDir, 'postmaster.pid');
  if (!existsSync(file)) return null;
  const pid = Number(readFileSync(file, 'utf8').split('\n')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    // Gone: Postgres clears a stale lock file itself when it starts.
    return null;
  }
}

/**
 * Starts the server on `dataDir` (initialising it the first time), or joins the one already
 * running there, and makes sure Uuli's database exists. Recovery after a crash can take a while
 * on a large cluster, so starting waits up to two minutes.
 */
export async function startServer(opts: ServerOptions): Promise<PgServer> {
  const log = opts.log ?? (() => {});
  const user = userInfo().username;
  mkdirSync(opts.socketDir, { recursive: true, mode: 0o700 });
  // A folder made earlier with wider rights is narrowed, so the socket is this user's alone.
  chmodSync(opts.socketDir, 0o700);
  mkdirSync(join(opts.dataDir, '..'), { recursive: true });
  await initialise(opts.dataDir, user, log);
  const major = clusterMajor(opts.dataDir);
  if (major !== POSTGRES_MAJOR)
    throw new Error(
      `The cluster in ${opts.dataDir} is Postgres ${major}; this Uuli runs ${POSTGRES_MAJOR}. It is left as it is.`
    );

  let child: Supervised | null = null;
  let exited: Promise<number | null>;
  let owned: boolean;
  const already = runningPid(opts.dataDir);
  if (already && (await tryConnect(opts.socketDir, user, 'postgres', async () => true))) {
    owned = false;
    log(`joined the Postgres server already running on ${opts.dataDir} (pid ${already})`);
    exited = new Promise((resolve) => {
      const t = setInterval(() => {
        try {
          process.kill(already, 0);
        } catch {
          clearInterval(t);
          resolve(null);
        }
      }, 1000);
      t.unref();
    });
  } else {
    owned = true;
    const { postgres } = binaries();
    // Fast shutdown (SIGINT): open transactions roll back, everything committed is on disk.
    child = startSupervised(postgres, ['-D', opts.dataDir, ...settings(opts.socketDir)], {
      onLine: log,
      stopSignal: 'SIGINT'
    });
    exited = child.exited;
    await ready(opts.socketDir, user, exited, 120_000);
  }

  const database = opts.database ?? DATABASE;
  if (!/^[a-z_][a-z0-9_]*$/.test(database))
    throw new Error(`Not a plain database name: ${database}`);
  await tryConnect(opts.socketDir, user, 'postgres', async (c) => {
    const r = await c.query('select 1 from pg_database where datname = $1', [database]);
    if (!r.rowCount)
      await c.query(`create database ${database}`).catch((e: { code?: string }) => {
        // Made meanwhile by another opener.
        if (e.code !== '42P04') throw e;
      });
    return true;
  });

  return {
    socketDir: opts.socketDir,
    user,
    database,
    owned,
    exited,
    async stop() {
      await child?.stop();
    }
  };
}
