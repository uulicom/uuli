// Where the Postgres Uuli runs lives: beside this package in development, or under the app's
// resources once bundled (`UULI_RESOURCES`), built by scripts/build-postgres.mjs for one system.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The major version Uuli's clusters are made with; it matches PGlite's (18). */
export const POSTGRES_MAJOR = 18;

/** This system's build folder name, as the build script names it. */
export const TARGET = `${process.platform}-${process.arch}`;

/** The folder holding bin/, lib/ and share/ for this system. */
export function assetsDir(): string {
  const fromEnv = process.env.UULI_RESOURCES
    ? join(process.env.UULI_RESOURCES, 'server', 'packages', 'postgres', 'assets', TARGET)
    : null;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', TARGET);
}

export function binaries(): { postgres: string; initdb: string; psql: string } {
  const bin = join(assetsDir(), 'bin');
  return { postgres: join(bin, 'postgres'), initdb: join(bin, 'initdb'), psql: join(bin, 'psql') };
}

/**
 * Whether this system has a Postgres build of the right major version. Only Apple silicon Macs
 * have one today; everywhere else Uuli keeps PGlite (the `postgres-native` capability).
 */
export function postgresPresent(): boolean {
  const versions = join(assetsDir(), 'VERSIONS.json');
  if (!existsSync(binaries().postgres) || !existsSync(versions)) return false;
  try {
    const v = JSON.parse(readFileSync(versions, 'utf8')) as { postgres?: string };
    return Number(String(v.postgres).split('.')[0]) === POSTGRES_MAJOR;
  } catch {
    return false;
  }
}
