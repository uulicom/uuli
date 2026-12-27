// Restricted local Git object access, including on PCs without a Git executable.
// No local Git configuration, hooks, filters, credentials or network transport.
import git from 'isomorphic-git';
import { replay } from './git-stack.ts';
import { join } from 'node:path';
import { mkdtemp, realpath, rename, rm, unlink, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { blob, filesAt, revision, writeTree } from './git-windows-tree.ts';
import {
  contents,
  directories,
  folder,
  fresh,
  oidOK,
  requireSafe,
  store,
  type Entry
} from './git-windows-files.ts';

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
async function existing(path: string, max?: number) {
  try {
    return await contents(path, max);
  } catch (e) {
    if (!missing(e)) throw e;
  }
}

// git maintenance can move our ref into packed-refs. Take Git’s lock
// and remove only the exact commit/ref line. Leave every other byte intact.
async function forgetPacked(common: string, tip: string, ref: string) {
  const file = join(common, 'packed-refs');
  const expected = Buffer.from(tip + ' ' + ref + '\n');
  const initial = await existing(file);
  if (!initial?.includes(expected)) return;
  const lock = file + '.lock';
  const handle = await open(lock, 'wx');
  let replaced = false;
  try {
    const packed = await contents(file);
    const at = packed.indexOf(expected);
    if (at < 0) return;
    const end = at + expected.length;
    requireSafe((at === 0 || packed[at - 1] === 10) && packed[end] !== 94);
    await handle.writeFile(Buffer.concat([packed.subarray(0, at), packed.subarray(end)]));
    await handle.close();
    requireSafe((await contents(file)).equals(packed));
    await rename(lock, file);
    replaced = true;
  } finally {
    await handle.close();
    if (!replaced) await unlink(lock);
  }
}

export async function checkpointGit(cwd: string, common: string, reg: string) {
  await folder(cwd);
  await folder(common);
  await folder(reg);
  requireSafe(
    reg === common ||
      (reg.startsWith(join(common, 'worktrees') + (process.platform === 'win32' ? '\\' : '/')) &&
        reg.split(/[\\/]/).length === common.split(/[\\/]/).length + 2)
  );
  const repo = store(common, cwd, reg);
  const objects = store(common, cwd, reg, undefined, false, true);
  async function refPath(chat: string, turn: string) {
    requireSafe([chat, turn].every((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)));
    return join(await directories(common, 'refs/uuli/checkpoints/' + chat), turn);
  }
  const read = async (oid: string) => filesAt(repo, oid, () => {});
  return {
    read,
    replay: (
      branch: string,
      head: string,
      base: string,
      onto: string,
      allowed: (file: string) => boolean
    ) => replay(repo, branch, head, base, onto, allowed),
    index: () => repo.index(),
    blob: (oid: string) => blob(repo, oid),
    revision: async (ref: string) => {
      try {
        return await revision(repo, ref);
      } catch {
        return undefined;
      }
    },
    // Rebuild a filtered tree when a tracked path is private, generated or a link.
    async tree(oid: string, allowed: (path: string) => boolean) {
      let filtered = false;
      const entries = await filesAt(repo, oid, () => {
        filtered = true;
      });
      for (const path of entries.keys())
        if (!allowed(path)) {
          entries.delete(path);
          filtered = true;
        }
      return { tree: filtered ? await writeTree(objects, entries) : oid, entries };
    },
    async retain(chat: string, turn: string, before: string, after: string) {
      requireSafe(oidOK(before) && oidOK(after));
      const author = {
        name: 'Uuli',
        email: 'checkpoint@uuli.invalid',
        timestamp: Math.floor(Date.now() / 1000),
        timezoneOffset: 0
      };
      const commit = (tree: string, parent: string[]) =>
        git.writeCommit({
          ...objects.options,
          commit: { tree, parent, author, committer: author, message: 'Local turn checkpoint\n' }
        });
      const tip = await commit(after, [await commit(before, [])]);
      await fresh(await refPath(chat, turn), tip + '\n');
      return tip;
    },
    async forget(chat: string, turn: string, tip: string) {
      requireSafe(oidOK(tip));
      const path = await refPath(chat, turn);
      const lock = path + '.lock';
      await fresh(lock, '');
      try {
        const data = await existing(path, 128);
        if (data) requireSafe(data.toString().trim() === tip);
        await forgetPacked(common, tip, 'refs/uuli/checkpoints/' + chat + '/' + turn);
        if (data) await unlink(path);
      } finally {
        await unlink(lock);
      }
    },
    // Only an explicit Stage or Unstage request calls this. Prepare a private
    // replacement, take Git's lock, then verify the real index byte for byte.
    async stage(
      path: string,
      was: Entry | undefined,
      next: Entry | undefined,
      current: () => boolean
    ) {
      const index = join(reg, 'index'),
        lock = index + '.lock';
      const scratch = await mkdtemp(join(await realpath(tmpdir()), 'uuli-tree-'));
      try {
        const original = await existing(index);
        if (original) await fresh(join(scratch, 'index'), original);
        const priv = store(common, cwd, reg, scratch);
        await priv.index(async (entries) => {
          const prior = entries.get(path);
          requireSafe(prior?.oid === was?.oid && prior?.mode === was?.mode);
          if (next) entries.set(path, next);
          else entries.delete(path);
        });
        const prepared = await contents(join(scratch, 'index'));
        await folder(reg);
        const handle = await open(lock, 'wx');
        let installed = false;
        try {
          await handle.writeFile(prepared);
          await handle.close();
          const actual = await existing(index);
          requireSafe((original ? actual?.equals(original) : !actual) && current());
          await rename(lock, index);
          installed = true;
        } finally {
          await handle.close();
          if (!installed) await unlink(lock);
        }
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
  };
}
