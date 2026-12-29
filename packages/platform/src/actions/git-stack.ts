// Replay linear, disjoint commits using the same restricted local store as
// checkpoints. Never invoke a repository's hooks, merge tools or filters.
import git from 'isomorphic-git';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { chmod, link, lstat, mkdtemp, realpath, rename, rm, unlink } from 'node:fs/promises';
import { blob, filesAt, revision, writeTree } from './git-windows-tree.ts';
import {
  contents,
  directories,
  folder,
  fresh,
  oidOK,
  requireSafe,
  store,
  type Entries,
  type Store
} from './git-windows-files.ts';

function changes(before: Entries, after: Entries) {
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (k) => before.get(k)?.oid !== after.get(k)?.oid || before.get(k)?.mode !== after.get(k)?.mode
  );
}
async function absent(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
export async function replay(
  repo: Store,
  branch: string,
  head: string,
  base: string,
  onto: string,
  allowed: (file: string) => boolean
) {
  const { reg, cwd, common } = repo;
  requireSafe(
    reg !== common &&
      /^((uuli\/[\w-]+-[a-f0-9]{12})|(feat\/[a-z0-9][a-z0-9-]{0,62}))$/.test(branch) &&
      [head, base, onto].every(oidOK)
  );
  const current = async () => {
    await folder(reg);
    const path = join(common, 'refs', 'heads', branch);
    requireSafe(
      (await contents(join(reg, 'HEAD'), 1024)).toString().trim() === 'ref: refs/heads/' + branch
    );
    // Never follow symbolic branches or overwrite a branch packed by gc.
    requireSafe((await contents(path, 128)).toString().trim() === head);
    for (const sentinel of [
      'MERGE_HEAD',
      'rebase-apply',
      'rebase-merge',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'locked'
    ])
      requireSafe(await absent(join(reg, sentinel)));
  };
  await current();
  requireSafe((await revision(repo)) === head);
  const previous = await filesAt(repo, head);
  requireSafe(!changes(previous, await repo.index()).length);
  const pending = [];
  for (let oid = head; oid !== base;) {
    // A person may already have finished the rebase in Git after a pause.
    // Refresh the saved base without replaying the parent's commits again.
    if (oid === onto)
      return {
        ok: true as const,
        tip: head,
        async apply(valid: () => boolean) {
          await current();
          requireSafe(valid());
        }
      };
    const { commit } = await git.readCommit({ ...repo.options, oid });
    requireSafe(
      commit.parent.length === 1 &&
        oidOK(commit.parent[0]) &&
        pending.length < 100 &&
        !commit.gpgsig
    );
    pending.unshift(commit);
    oid = commit.parent[0];
  }
  const objects = store(common, cwd, reg, undefined, false, true);
  const next = await filesAt(repo, onto);
  let last = await filesAt(repo, base);
  let tip = onto;
  for (const commit of pending) {
    const after = await filesAt(repo, commit.tree);
    const delta = changes(last, after);
    const conflict = delta.filter((file) => {
      requireSafe(allowed(file));
      const status = next.get(file);
      return ![last.get(file), after.get(file)].some(
        (e) => e?.oid === status?.oid && e?.mode === status?.mode
      );
    });
    if (conflict.length) return { ok: false as const, conflict: conflict.slice(0, 120) };
    for (const file of delta) {
      const row = after.get(file);
      if (row) next.set(file, row);
      else next.delete(file);
    }
    // Reject file/directory collisions and ambiguous case-folded paths.
    const tree = await writeTree(objects, next);
    requireSafe(!changes(next, await filesAt(repo, tree)).length);
    tip = await git.writeCommit({ ...objects.options, commit: { ...commit, tree, parent: [tip] } });
    last = after;
  }

  return prepareUpdate(repo, branch, head, previous, next, tip, allowed, current, 'rebase');
}

export async function prepareUpdate(
  repo: Store,
  branch: string,
  head: string,
  previous: Entries,
  next: Entries,
  tip: string,
  allowed: (file: string) => boolean,
  current: () => Promise<void>,
  operation: 'snapshot' | 'merge' | 'rebase'
) {
  const { reg, cwd, common } = repo;
  const edits = operation === 'snapshot' ? [] : changes(previous, next);
  requireSafe(edits.length <= 500);
  async function verify(file: string) {
    const path = join(cwd, file);
    requireSafe(allowed(file));
    const entry = previous.get(file);
    if (!entry) requireSafe(await absent(path));
    else requireSafe((await contents(path)).equals(await blob(repo, entry.oid)));
  }
  for (const file of edits) await verify(file);
  return {
    ok: true as const,
    tip,
    async apply(valid: () => boolean) {
      const original = await contents(join(reg, 'index'));
      const scratch = await mkdtemp(join(await realpath(tmpdir()), 'uuli-tree-'));
      const ref = join(common, 'refs', 'heads', branch);
      const index = join(reg, 'index');
      const id = randomUUID();
      const undo: (() => Promise<void>)[] = [];
      const cleanup: string[] = [];
      const locks = new Set<string>();
      let success = false;
      try {
        await fresh(join(scratch, 'index'), original);
        await store(common, cwd, reg, scratch).index(async (entries) => {
          entries.clear();
          for (const [file, e] of next) entries.set(file, e);
        });
        const prepared = await contents(join(scratch, 'index'));
        await current();
        requireSafe(valid());
        for (const [path, bytes] of [
          [ref, tip + '\n'],
          [index, prepared]
        ] as const) {
          await fresh(path + '.lock', bytes);
          locks.add(path + '.lock');
        }
        requireSafe(
          (await contents(index)).equals(original) && !changes(previous, await repo.index()).length
        );
        if (operation === 'rebase')
          await fresh(join(await directories(common, 'refs/uuli/before-rebase'), id), head + '\n');
        for (const file of edits) {
          await verify(file);
          const path = join(cwd, file);
          const before = previous.get(file);
          const after = next.get(file);
          requireSafe(valid() && allowed(file));
          if (dirname(file) !== '.') await directories(cwd, dirname(file).split('\\').join('/'));
          requireSafe(valid() && allowed(file));
          if (before) {
            const backup = path + '.uuli-' + id;
            requireSafe(await absent(backup));
            await rename(path, backup);
            undo.push(async () => {
              await link(backup, path);
              await unlink(backup);
            });
            requireSafe((await contents(backup)).equals(await blob(repo, before.oid)));
            cleanup.push(backup);
          }
          if (after) {
            const data = await blob(repo, after.oid);
            await fresh(path, data);
            undo.push(async () => {
              if ((await contents(path)).equals(data)) await unlink(path);
            });
            if (after.mode === '100755') await chmod(path, 0o755);
          }
        }
        await current();
        requireSafe(
          (await contents(index)).equals(original) &&
            (await contents(index + '.lock')).equals(prepared) &&
            (await contents(ref + '.lock', 128)).toString() === tip + '\n' &&
            valid()
        );
        await rename(index + '.lock', index);
        locks.delete(index + '.lock');
        undo.push(async () => {
          if ((await contents(index)).equals(prepared)) {
            await fresh(index + '.lock', original);
            await rename(index + '.lock', index);
          }
        });
        await rename(ref + '.lock', ref);
        locks.delete(ref + '.lock');
        success = true;
      } finally {
        if (!success) for (const restore of undo.reverse()) await restore().catch(() => {});
        else for (const path of cleanup) await unlink(path).catch(() => {});
        for (const lock of locks) await unlink(lock).catch(() => {});
        await rm(scratch, { recursive: true, force: true });
      }
    }
  };
}
