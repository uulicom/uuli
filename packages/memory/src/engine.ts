import { measure } from './diagnostics.ts';
// Which database memory lives in (docs/decisions/2026-12-04_uuli-runs-its-own-postgres.md).
//
// Uuli's own Postgres (@uuli/postgres) wherever there is a build for the system and the capability
// table says it works (Apple silicon Macs); PGlite everywhere else. UULI_DB=pglite asks for
// PGlite anyway (to compare the two); UULI_DB=postgres asks for Postgres and fails plainly where
// there is none. The first time Postgres opens on a home that has a PGlite database, that database
// is copied in, once (`migrate.ts`). Postgres falls back to PGlite only while it has never been
// used: once memory lives in Postgres, a Postgres that will not start is an error, never a quiet
// switch to the older copy.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite, types } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { available } from '@uuli/platform';
import { openNative, postgresPresent } from '@uuli/postgres';
import type { Db } from './db.ts';
import { copyFromPglite } from './migrate.ts';
import { SCHEMA } from './schema.ts';

export type Engine = 'postgres' | 'pglite';

const log = (line: string) => console.error(`uuli: memory: ${line}`);

/** Whether this system can run Uuli's own Postgres. */
export function postgresAvailable(): boolean {
  return available('postgres-native') && postgresPresent();
}

/** The engine this process should use. */
export function chosenEngine(): Engine {
  // The eval pins the clock inside its process (UULI_CLOCK), and SQL's now() must read it too:
  // only PGlite, which runs in the process, can. A Postgres server keeps the real time.
  if (process.env.UULI_CLOCK) return 'pglite';
  // Under node --test, PGlite unless the run asks for Postgres, so a plain test run is the same
  // everywhere and UULI_TEST_DB=postgres proves the same tests on Postgres.
  if (process.env.NODE_TEST_CONTEXT)
    return process.env.UULI_TEST_DB === 'postgres' && postgresAvailable() ? 'postgres' : 'pglite';
  const asked = process.env.UULI_DB;
  if (asked === 'pglite') return 'pglite';
  if (asked === 'postgres' && !postgresAvailable())
    throw new Error(
      'UULI_DB=postgres, but there is no Postgres build for this system (npm run build-postgres -w @uuli/postgres)'
    );
  return postgresAvailable() ? 'postgres' : 'pglite';
}

/**
 * PGlite's open options: pgvector, and a `date` read back as the day string, since PGlite's own
 * reader makes UTC midnight, the evening before anywhere west of Greenwich.
 */
export const PGLITE_OPTIONS = {
  extensions: { vector },
  parsers: { [types.DATE]: (v: string) => v }
};

/** This computer's time zone, which every session is set to, since SQL reads a day in it. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

async function openPglite(dir: string): Promise<PGlite> {
  mkdirSync(dir, { recursive: true });
  return PGlite.create(dir, PGLITE_OPTIONS);
}

/** Written once memory has opened in Postgres: from then on it never falls back. */
const IN_USE = 'in-use';

/**
 * Opens memory's database in `home`: Postgres in `home/postgres`, PGlite in `home/db`. The schema
 * is the caller's to apply (`prepare`); a PGlite copy is brought into Postgres first.
 */
export async function openDb(home: string): Promise<{ db: Db; engine: Engine }> {
  if (chosenEngine() === 'pglite')
    return { db: await openPglite(join(home, 'db')), engine: 'pglite' };
  const pgHome = join(home, 'postgres');
  const used = existsSync(join(pgHome, IN_USE));
  let native: Db | null = null;
  try {
    native = await openNative({
      home: pgHome,
      log: (l) => log(`postgres: ${l}`),
      timeZone: localZone()
    });
    await native.exec(SCHEMA);
    await measure('migration', () => copyFromPglite(join(home, 'db'), native!, log));
    writeFileSync(join(pgHome, IN_USE), `${new Date().toISOString()}\n`);
    return { db: native, engine: 'postgres' };
  } catch (e) {
    await native?.close().catch(() => {});
    if (used || process.env.UULI_DB === 'postgres') throw e;
    log('Postgres could not open. Memory will use PGlite this time.');
    await measure('fallback', async () => {});
    return { db: await openPglite(join(home, 'db')), engine: 'pglite' };
  }
}

type Shared = { home: string; ready: Promise<Db>; n: number };
const g = globalThis as unknown as { uuliTestPostgres?: Shared };

/**
 * A fresh, empty database for a test. PGlite in memory, unless UULI_TEST_DB=postgres: then one
 * Postgres per test process, with a new database for each call, so the same tests prove both.
 */
export async function openTemporary(): Promise<Db> {
  if (process.env.UULI_TEST_DB !== 'postgres') return PGlite.create(PGLITE_OPTIONS);
  if (!g.uuliTestPostgres) {
    const home = mkdtempSync(join(tmpdir(), 'uuli-test-pg-'));
    g.uuliTestPostgres = { home, ready: openNative({ home, log: () => {} }), n: 0 };
  }
  const shared = g.uuliTestPostgres;
  await shared.ready;
  return openNative({
    home: shared.home,
    database: `t_${process.pid}_${++shared.n}`,
    log: () => {},
    timeZone: localZone()
  });
}
