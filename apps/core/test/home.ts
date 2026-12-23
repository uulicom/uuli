// The throwaway home every test file starts from, so no test reads or writes the real one.
// Call `useThrowawayHome` at the top of a test file, before the first `await import` of app
// code: memory and the watcher read these variables when they first run.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

export type HomeOptions = {
  /** Also a made-up home to scan, `<dir>/home`, as UULI_SCAN_HOME. */
  scan?: boolean;
  /** Also a temp folder of the file's own, `<dir>/tmp`, as TMPDIR. */
  tmp?: boolean;
  /** Set false only for a test that closes the shared database itself. */
  closeMemory?: boolean;
};

/**
 * Points HOME (`<dir>/login`), UULI_HOME (`<dir>/uuli`) and the watcher switch at a fresh folder
 * named for `tag`, and after the file's tests puts them back and deletes the folder. Returns the
 * folder, for any other made-up paths a test needs inside it.
 */
export function useThrowawayHome(tag: string, options: HomeOptions = {}): string {
  const dir = mkdtempSync(join(tmpdir(), `uuli-${tag}-`));
  const folders: Record<string, string> = {
    HOME: join(dir, 'login'),
    UULI_HOME: join(dir, 'uuli')
  };
  if (process.platform === 'win32') {
    // Windows resolves the home and browser profiles independently of HOME.
    folders.USERPROFILE = folders.HOME;
    folders.APPDATA = join(folders.HOME, 'AppData', 'Roaming');
    folders.LOCALAPPDATA = join(folders.HOME, 'AppData', 'Local');
    if (options.tmp) folders.TEMP = folders.TMP = join(dir, 'tmp');
  }
  if (options.scan) folders.UULI_SCAN_HOME = join(dir, 'home');
  if (options.tmp) folders.TMPDIR = join(dir, 'tmp');
  const kept = Object.fromEntries(
    [...Object.keys(folders), 'UULI_NO_WATCH'].map((key) => [key, process.env[key]])
  );
  for (const [key, path] of Object.entries(folders)) {
    process.env[key] = path;
    mkdirSync(path, { recursive: true });
  }
  process.env.UULI_NO_WATCH = '1';
  after(async () => {
    try {
      // A PGlite timer can hold a finished worker open for ten seconds.
      // Never open a database just to close it during teardown.
      if (options.closeMemory !== false) {
        const { memory, memoryEngine } = await import('@uuli/memory');
        if (memoryEngine()) await (await memory()).close();
      }
    } finally {
      for (const [key, value] of Object.entries(kept)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return dir;
}

/**
 * Empties memory so the next block starts on a store as a fresh open leaves it: every public
 * table truncated and its ids restarted. The `once` setting stays, because a fresh open records
 * its one-time steps there, and without it the next open would run them again.
 */
export async function emptyMemory(): Promise<void> {
  // Imported here, not at the top, so a file that only needs the home does not load the database.
  const { memory } = await import('@uuli/memory');
  const { db } = await memory();
  const { rows } = await db.query<{ tablename: string }>(
    `select tablename from pg_tables where schemaname = 'public' and tablename <> 'settings'`
  );
  await db.transaction(async (tx) => {
    await tx.exec(
      `truncate ${rows.map((r) => `"${r.tablename}"`).join(', ')} restart identity cascade`
    );
    await tx.exec(`delete from settings where key <> 'once'`);
  });
}

/** Exercise role and contact labels with an explicit opt-out. Restore the profile after the test. */
export async function namesOff(t: import('node:test').TestContext): Promise<void> {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  const before =
    await mem.getSetting<import('../src/lib/server/people.ts').PeopleSettings>('people');
  await mem.setSetting('people', { about: before?.about ?? {}, shareNames: false });
  t.after(async () => {
    if (before === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', before);
  });
}
