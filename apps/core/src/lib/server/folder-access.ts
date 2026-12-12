// Desktop, Documents and Downloads: macOS asks the user before an app first reads each one, and
// the read waits until they answer. Uuli reads one only once it may: Full Disk Access, or the
// folder's own Allow. It asks macOS only when the user can expect the question (their click, or a
// run they started), and always off the server's thread with a time limit, so an unanswered
// question never holds the server. A read in the background never asks.
import { join, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import { memory } from '@uuli/memory';
import { isSandboxed, os } from '@uuli/platform';
import { fullDiskGranted } from './full-disk.ts';
import { isScratchCopy, NO_HOME, readHome } from './homes.ts';

export const GUARDED = ['desktop', 'documents', 'downloads'] as const;
export type Guarded = (typeof GUARDED)[number];

/** Each guarded folder's name in the home folder, as macOS and the person call it. */
export const GUARDED_NAME: Record<Guarded, string> = {
  desktop: 'Desktop',
  documents: 'Documents',
  downloads: 'Downloads'
};

/**
 * Where a guarded folder stands for Uuli: `allowed` (Full Disk Access or the folder's own Allow),
 * `denied` (Don't Allow, which macOS keeps), `asking` (its question is up), `skipped` (the person
 * chose not to share it) or `unknown` (never asked).
 */
export type FolderAccess = 'allowed' | 'denied' | 'asking' | 'skipped' | 'unknown';

type Kept = Partial<Record<Guarded, 'allowed' | 'denied' | 'skipped'>>;
type Read = 'allowed' | 'denied' | 'missing';

const SETTING = 'folder-access';

/**
 * Reads the folder's listing once on a thread of its own, so the server's thread and Node's file
 * threads never wait on macOS's question. Resolves when macOS answers.
 */
function readOffThread(path: string): Promise<Read> {
  return new Promise((resolve) => {
    const worker = new Worker(
      `const { readdirSync } = require('node:fs');
       const { parentPort, workerData } = require('node:worker_threads');
       let r = 'allowed';
       try { readdirSync(workerData); }
       catch (e) { r = e && (e.code === 'EPERM' || e.code === 'EACCES') ? 'denied' : 'missing'; }
       parentPort.postMessage(r);`,
      { eval: true, workerData: path }
    );
    // A question left up must never keep Uuli from quitting.
    worker.unref();
    worker.once('message', (r: Read) => resolve(r));
    worker.once('error', () => resolve('missing'));
  });
}

let reader: (path: string) => Promise<Read> = readOffThread;

/** A test's stand-in for macOS: what reading each folder answers, and when. */
export function useFolderReader(fn: ((path: string) => Promise<Read>) | null): void {
  reader = fn ?? readOffThread;
  asking.clear();
}

/** Whether this copy reads a real Mac's home, where macOS asks. Never a test or a scratch copy. */
function asksHere(): boolean {
  return os === 'darwin' && !isSandboxed() && !isScratchCopy() && readHome() !== null;
}

const home = () => readHome() ?? NO_HOME;

/** The guarded folder that holds `path` (or is it), or null. */
export function guardedOf(path: string): Guarded | null {
  for (const g of GUARDED) {
    const top = join(home(), GUARDED_NAME[g]);
    if (path === top || path.startsWith(top + sep)) return g;
  }
  return null;
}

/** The questions up now, one per folder, shared by everyone who asks meanwhile. */
const asking = new Map<Guarded, Promise<Read>>();

function ask(g: Guarded): Promise<Read> {
  let p = asking.get(g);
  if (!p) {
    p = reader(join(home(), GUARDED_NAME[g])).then(async (r) => {
      asking.delete(g);
      if (r !== 'missing') await (await memory()).mergeSetting(SETTING, { [g]: r }).catch(() => {});
      return r;
    });
    asking.set(g, p);
  }
  return p;
}

const after = (ms: number) => new Promise<'asking'>((r) => setTimeout(() => r('asking'), ms));

/** Each guarded folder as Uuli may read it now. Asks nothing. */
export async function folderAccess(): Promise<Record<Guarded, FolderAccess>> {
  const all = (a: FolderAccess) => Object.fromEntries(GUARDED.map((g) => [g, a]));
  if (!asksHere() || fullDiskGranted()) return all('allowed') as Record<Guarded, FolderAccess>;
  const kept = (await (await memory()).getSetting<Kept>(SETTING)) ?? {};
  return Object.fromEntries(
    GUARDED.map((g) => [g, asking.has(g) ? 'asking' : (kept[g] ?? 'unknown')])
  ) as Record<Guarded, FolderAccess>;
}

/**
 * Asks macOS for one folder, on the person's click or a run they started. Waits up to `waitMs`
 * for the answer; `asking` means the question is still up, and its answer is kept when it comes.
 */
export async function askFolder(g: Guarded, waitMs = 1500): Promise<FolderAccess> {
  if (!asksHere() || fullDiskGranted()) return 'allowed';
  const r = await Promise.race([ask(g), after(waitMs)]);
  return r === 'missing' ? 'allowed' : r;
}

/** The person chose not to share these: never read, never asked, until they allow one. */
export async function skipFolders(): Promise<void> {
  const now = await folderAccess();
  const skipped = GUARDED.filter((g) => now[g] === 'unknown');
  if (skipped.length)
    await (
      await memory()
    ).mergeSetting(SETTING, Object.fromEntries(skipped.map((g) => [g, 'skipped'])));
}

/**
 * The folders a read may open now, asking nothing: a guarded one only once allowed. For every
 * reader that runs on its own (the code-folder search, the watcher).
 */
export async function readableNow(folders: string[]): Promise<string[]> {
  const now = await folderAccess();
  return folders.filter((f) => {
    const g = guardedOf(f);
    return !g || now[g] === 'allowed';
  });
}

/**
 * The folders a run the person started reads. A guarded folder never asked is asked now, since
 * they just pressed the button; one still unanswered after `waitMs` is left out of this run, and
 * read by the next once allowed. Skipped and denied folders are left out without asking.
 */
export async function foldersForRun(folders: string[], waitMs = 15_000): Promise<string[]> {
  const now = await folderAccess();
  const wanted = new Set(folders.map(guardedOf).filter((g): g is Guarded => !!g));
  const answers = new Map<Guarded, FolderAccess>();
  await Promise.all(
    [...wanted].map(async (g) => {
      const a = now[g] === 'unknown' || now[g] === 'asking' ? await askFolder(g, waitMs) : now[g];
      answers.set(g, a);
    })
  );
  return folders.filter((f) => {
    const g = guardedOf(f);
    return !g || answers.get(g) === 'allowed';
  });
}
