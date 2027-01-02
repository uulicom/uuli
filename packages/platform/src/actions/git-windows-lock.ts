// Git's own lock files, held for as long as a change needs them. Each folder of
// records says which lock files are ours, so a later call can release them after
// a crash and never touch one that another Git tool made.
import { lstat, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  absent,
  contents,
  errorCode,
  folder,
  forward,
  place,
  requireSafe,
  safeName,
  WorktreeIssue
} from './git-windows-files.ts';

// Another Git tool can hold a lock with the very same bytes. Only the file itself
// proves a lock is ours, so its record is written before the lock appears.
async function lockId(path: string) {
  if (await absent(path)) return;
  const s = await lstat(path, { bigint: true });
  return s.isFile() ? `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}` : undefined;
}
async function claim(common: string, dir: string, name: string, from: string, path: string) {
  const owner = join(dir, name + '.owner');
  const record = { id: (await lockId(from)) ?? '', path: forward(relative(common, path)) };
  await writeFile(owner + '.tmp', JSON.stringify(record), { flush: true });
  await rename(owner + '.tmp', owner);
}
async function claimed(common: string, dir: string, name: string) {
  const owner = join(dir, name + '.owner');
  if (await absent(owner)) return;
  const { id, path } = JSON.parse((await contents(owner, 8192)).toString()) as {
    id: string;
    path: string;
  };
  requireSafe(/^(?:refs\/heads|worktrees)\/.+\.lock$/.test(safeName(path)));
  return { id, path: join(common, path) };
}

/** Take a lock the way Git does. Never waits, and never replaces another one. */
export async function takeLock(common: string, dir: string, name: string, path: string) {
  // Draft it among the records. Git must never see a partial lock, or a stray
  // file among its branches.
  const draft = join(dir, name);
  await rm(draft, { force: true });
  await writeFile(draft, 'Uuli\n', { flag: 'wx', flush: true });
  await claim(common, dir, name, draft, path);
  try {
    // Without hard links the lock is a copy, known only once it exists. A stop
    // right here leaves a lock for the person to clear, never someone else's gone.
    if (!(await place(draft, path))) await claim(common, dir, name, path, path);
  } catch (e) {
    await rm(draft, { force: true });
    if (errorCode(e) === 'EEXIST') {
      await rm(join(dir, name + '.owner'), { force: true });
      throw new WorktreeIssue('busy');
    }
    throw e;
  }
}

const names = async (dir: string) =>
  (await readdir(await folder(dir)))
    .filter((name) => name.endsWith('.lock.owner'))
    .map((name) => name.slice(0, -'.owner'.length));

/** Whether every lock taken with these records is still in place and ours. */
export async function holdsLocks(common: string, dir: string) {
  for (const name of await names(dir)) {
    const lock = await claimed(common, dir, name);
    if (!lock?.id || lock.id !== (await lockId(lock.path))) return false;
  }
  return true;
}

/** Release only locks these records took. Another Git process keeps its own. */
export async function releaseLocks(common: string, dir: string, only = (_name: string) => true) {
  for (const name of await names(dir)) {
    if (!only(name)) continue;
    const lock = await claimed(common, dir, name);
    if (!lock) continue;
    // Look again once nothing else can reach it by name. A lock that changed
    // hands in between goes straight back.
    const aside = join(dir, name + '.released');
    if (lock.id && lock.id === (await lockId(lock.path))) await rename(lock.path, aside);
    if (!(await absent(aside))) {
      if (lock.id === (await lockId(aside))) await rm(aside);
      else
        await place(aside, lock.path).catch((e) => {
          if (errorCode(e) !== 'EEXIST') throw e;
        });
    }
    await rm(join(dir, name + '.owner'));
  }
}
