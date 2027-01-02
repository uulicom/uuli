// Delete a reviewed checkout without ever deleting something newer. Every file,
// ignored ones included, must still be the one that was there at the review.
import { lstatSync, unlinkSync, type BigIntStats } from 'node:fs';
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { absent, errorCode, folder, fresh, WorktreeIssue } from './git-windows-files.ts';

type Found = { dir: boolean; reviewed: string; saved: string };
type Manifest = Map<string, Found>;
const atOnce = 64;

function described(s: BigIntStats): Found {
  // Links and junctions count as files. Nothing behind them is read or deleted.
  const dir = s.isDirectory();
  const saved = dir ? `${s.dev}:${s.ino}` : `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
  // Deleting one of two hard links changes the other's ctime, so only a review,
  // where nothing should change at all, looks at that.
  return { dir, saved, reviewed: dir ? saved : `${saved}:${s.ctimeNs}` };
}

const find = async (path: string) => described(await lstat(path, { bigint: true }));

/** Everything below a folder, each parent before its children. */
export async function manifest(root: string): Promise<Manifest> {
  const found: Manifest = new Map();
  let level = [''];
  while (level.length) {
    const next: string[] = [];
    for (const parent of level) {
      const names = (await readdir(join(root, parent))).sort();
      for (let i = 0; i < names.length; i += atOnce) {
        const part = names.slice(i, i + atOnce).map((name) => parent + name);
        const entries = await Promise.all(part.map((name) => find(join(root, name))));
        part.forEach((name, n) => {
          found.set(name, entries[n]);
          if (entries[n].dir) next.push(name + '/');
        });
      }
    }
    level = next;
  }
  return found;
}

/** Changes when a file, or anything inside a folder, is saved, added or removed. */
export async function treeIdentity(path: string): Promise<string | null> {
  if (await absent(path)) return null;
  const top = await find(path);
  if (!top.dir) return top.reviewed;
  const hash = createHash('sha256').update(top.reviewed);
  for (const [name, { reviewed }] of await manifest(path))
    hash.update(JSON.stringify([name, reviewed]));
  return hash.digest('hex');
}

// A virus scanner can hold a file for a moment.
async function patiently(act: () => void | Promise<void>) {
  for (let tries = 0; ; tries++)
    try {
      return await act();
    } catch (e) {
      if (tries === 3 || !['EBUSY', 'EPERM'].includes(errorCode(e) ?? '')) throw e;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

/**
 * Delete what the manifest lists. Anything newer stops here with the rest still in
 * place. On Windows the folder could only move while no app had a file inside it
 * open, so nothing can save into these files any more.
 */
export async function discard(root: string, known: Manifest) {
  let count = 0;
  for (const [name, { dir, saved }] of known) {
    if (dir || name === '.git') continue;
    const path = join(root, name);
    // Look and delete in one go, with nothing of ours in between.
    await patiently(() => {
      const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!now || described(now).saved !== saved) throw new WorktreeIssue('stale', [name]);
      unlinkSync(path);
    });
    if (++count % atOnce === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  const empty = async (name: string, allowed: string[] = []) => {
    const left = (await readdir(join(root, name))).filter((file) => !allowed.includes(file));
    if (left.length)
      throw new WorktreeIssue(
        'stale',
        left.map((file) => join(name, file))
      );
  };
  const dirs = [...known].filter(([, { dir }]) => dir).reverse();
  for (const [name] of dirs) {
    await empty(name);
    await patiently(() => rmdir(join(root, name)));
  }
  // The link to Git goes last, so a folder that is put back still works.
  await empty('', ['.git']);
  const marker = join(root, '.git');
  const { saved } = known.get('.git') ?? {};
  if ((await find(marker)).saved !== saved) throw new WorktreeIssue('stale', ['.git']);
  await unlink(marker);
  await patiently(() => rmdir(root));
}

/** Give a folder that could not be deleted its link to Git again. */
export async function relink(root: string, text: string) {
  if (await absent(join(await folder(root), '.git'))) await fresh(join(root, '.git'), text);
}
