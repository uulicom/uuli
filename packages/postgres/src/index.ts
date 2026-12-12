// @uuli/postgres: the Postgres Uuli runs beside itself
// (docs/decisions/2026-12-04_uuli-runs-its-own-postgres.md), and a connection to it that answers
// as PGlite does. The memory package opens it with `openNative`; everything else goes through
// memory.
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeDb, type ConnectTo } from './client.ts';
import { startServer, type PgServer } from './server.ts';

export {
  NativeDb,
  parseArray,
  type ExecOptions,
  type Field,
  type Queryable,
  type Results
} from './client.ts';
export { assetsDir, binaries, postgresPresent, POSTGRES_MAJOR, TARGET } from './paths.ts';
export { DATABASE, startServer, type PgServer, type ServerOptions } from './server.ts';

/** A Unix socket's path may be at most 103 bytes on the Mac (104 with its closing zero). */
const SOCKET_PATH_MAX = 103;
const SOCKET_NAME = '.s.PGSQL.5432';

/**
 * The socket's folder: inside the cluster's own folder when the path fits, else a short folder in
 * this user's private temporary folder, named after the cluster so each has its own.
 */
export function socketDirFor(home: string): string {
  const inside = join(home, 'run');
  if (Buffer.byteLength(join(inside, SOCKET_NAME)) <= SOCKET_PATH_MAX) return inside;
  const id = createHash('sha256').update(home).digest('hex').slice(0, 12);
  return join(tmpdir(), `uuli-pg-${id}`);
}

export interface NativeOptions {
  /** The folder Uuli's Postgres lives in: `data/` (the cluster) and `run/` (the socket). */
  home: string;
  log?: (line: string) => void;
  /** The database to use, made if missing (`uuli` by default). */
  database?: string;
  /** The time zone every connection's session is set to; the server's UTC when absent. */
  timeZone?: string;
}

/**
 * Starts (or joins) the server in `home` and connects to Uuli's database. When the server stops
 * on its own (a crash, someone ending it), the next query starts it again and reconnects.
 * Closing stops the server if this process started it.
 */
export async function openNative(opts: NativeOptions): Promise<NativeDb> {
  const log = opts.log ?? ((line: string) => console.log(`uuli: postgres: ${line}`));
  const options = {
    dataDir: join(opts.home, 'data'),
    socketDir: socketDirFor(opts.home),
    log,
    database: opts.database
  };
  let server: PgServer | null = null;
  let starting: Promise<PgServer> | null = null;
  let closing = false;

  const start = async (): Promise<PgServer> => {
    const s = await startServer(options);
    void s.exited.then((code) => {
      if (server !== s) return;
      server = null;
      if (!closing)
        log(`the server stopped (exit ${code ?? 'unknown'}); it starts again on the next query`);
    });
    server = s;
    return s;
  };
  const ensure = async (): Promise<ConnectTo> => {
    const s = server ?? (await (starting ??= start().finally(() => (starting = null))));
    return {
      socketDir: s.socketDir,
      user: s.user,
      database: s.database,
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {})
    };
  };
  await ensure();
  return new NativeDb(ensure, async () => {
    closing = true;
    await server?.stop();
  });
}
