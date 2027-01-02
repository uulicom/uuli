// Replay linear, disjoint commits using the same restricted local store as
// checkpoints. Never invoke a repository's hooks, merge tools or filters.
import git from 'isomorphic-git';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { filesAt, revision, writeTree } from './git-windows-tree.ts';
import { applyUpdate, checkFiles, recoverUpdate, type Guard } from './git-windows-update.ts';
import {
  absent,
  contents,
  directories,
  folder,
  fresh,
  indexBytes,
  oidOK,
  requireSafe,
  store,
  type Entries,
  type Store
} from './git-windows-files.ts';

export function changes(before: Entries, after: Entries) {
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (k) => before.get(k)?.oid !== after.get(k)?.oid || before.get(k)?.mode !== after.get(k)?.mode
  );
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
  const current = async (tip = head) => {
    await folder(reg);
    const path = join(common, 'refs', 'heads', branch);
    requireSafe(
      (await contents(join(reg, 'HEAD'), 1024)).toString().trim() === 'ref: refs/heads/' + branch
    );
    // Never follow symbolic branches or overwrite a branch packed by gc.
    requireSafe((await contents(path, 128)).toString().trim() === tip);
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
  // A rebase cut short goes back to its start unless someone edited a file since.
  await recoverUpdate(repo, 'undo', () => ({ current, valid: () => true }));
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
    if (conflict.length) return { ok: false as const, conflict };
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

  return prepareUpdate(repo, branch, head, previous, next, tip, allowed, current);
}

export async function prepareUpdate(
  repo: Store,
  branch: string,
  head: string,
  previous: Entries,
  next: Entries,
  tip: string,
  allowed: (file: string) => boolean,
  current: Guard['current']
) {
  const files = changes(previous, next).map((path) => ({
    path,
    before: previous.get(path) ?? null,
    after: next.get(path) ?? null
  }));
  await checkFiles(repo, files, (file) => requireSafe(allowed(file)));
  return {
    ok: true as const,
    tip,
    async apply(valid: () => boolean) {
      const before = await contents(join(repo.reg, 'index'));
      requireSafe(!changes(previous, await repo.index()).length);
      const after = indexBytes([...next].map(([path, e]) => ({ ...e, path, stage: 0 })));
      await fresh(
        join(await directories(repo.common, 'refs/uuli/before-rebase'), randomUUID()),
        head + '\n'
      );
      await applyUpdate(repo, { operation: 'rebase', branch, head, tip, files }, before, after, {
        current,
        valid: () => valid() && files.every((file) => allowed(file.path))
      });
    }
  };
}
