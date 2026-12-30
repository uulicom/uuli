// Team commits use the same virtual filesystem and locked ref/index
// transaction as stack replay. A conflict leaves the checkout unchanged.
import git from 'isomorphic-git';
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import {
  contents,
  oidOK,
  registered,
  requireSafe,
  safeName,
  store,
  type Store,
  type Entry
} from './git-windows-files.ts';
import { filesAt, revision, writeTree } from './git-windows-tree.ts';
import { prepareUpdate } from './git-stack.ts';
import type { WindowsTree } from './git-windows.ts';

const same = (a?: Entry, b?: Entry) => a?.mode === b?.mode && a?.oid === b?.oid;
export async function updateTeam(
  repo: Store,
  tree: WindowsTree,
  [action, ...args]: string[],
  signal?: AbortSignal
) {
  const { branch } = tree;
  const { common, cwd, reg } = repo;
  const head = await revision(repo);
  const current = async () => {
    signal?.throwIfAborted();
    requireSafe(
      (await registered(tree, cwd)) === reg &&
        (await contents(join(reg, 'HEAD'), 1024)).toString().trim() ===
          'ref: refs/heads/' + branch &&
        (await contents(join(common, 'refs', 'heads', branch), 128)).toString().trim() === head
    );
    for (const name of [
      'locked',
      'MERGE_HEAD',
      'rebase-apply',
      'rebase-merge',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD'
    ]) {
      try {
        await lstat(join(reg, name));
        throw Error('Busy checkout');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
  };
  await current();
  const previous = await filesAt(repo, head);
  const next = new Map(previous);
  const objects = store(common, cwd, reg, undefined, false, true);
  const parent = [head];
  if (action === 'snapshot') {
    requireSafe(args.length > 0 && args.length <= 500);
    for (const file of args) {
      signal?.throwIfAborted();
      const path = join(cwd, safeName(file));
      let blob;
      try {
        blob = await contents(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || !next.delete(file)) throw e;
        continue;
      }
      const oid = await git.writeBlob({ ...objects.options, blob });
      next.set(file, { oid, mode: previous.get(file)?.mode ?? '100644' });
    }
  } else {
    const [tip] = args;
    requireSafe(
      action === 'merge' && branch.endsWith('/integrated') && args.length === 1 && oidOK(tip)
    );
    const bases = await git.findMergeBase({ ...repo.options, oids: [head, tip] });
    requireSafe(bases.length === 1);
    if (bases[0] === tip) return '';
    const base = await filesAt(repo, bases[0]);
    const incoming = await filesAt(repo, tip);
    const conflicts = [];
    for (const file of new Set([...base.keys(), ...incoming.keys()])) {
      const before = base.get(file),
        after = incoming.get(file),
        ours = previous.get(file);
      if (same(before, after) || same(ours, after)) continue;
      if (!same(ours, before)) conflicts.push(file);
      else if (after) next.set(file, after);
      else next.delete(file);
    }
    if (conflicts.length) return conflicts.slice(0, 120).join('\0') + '\0';
    parent.push(tip);
  }
  const oid = await writeTree(objects, next);
  const checked = await filesAt(repo, oid);
  requireSafe(
    checked.size === next.size && [...next].every(([file, row]) => same(row, checked.get(file)))
  );
  const author = {
    name: 'Uuli',
    email: 'worker@uuli.invalid',
    timestamp: Math.floor(Date.now() / 1000),
    timezoneOffset: 0
  };
  const message = action === 'snapshot' ? 'Save isolated worker changes' : 'Combine worker changes';
  const tip = await git.writeCommit({
    ...objects.options,
    commit: { tree: oid, parent, message, author, committer: author }
  });
  const update = await prepareUpdate(
    repo,
    branch,
    head,
    previous,
    next,
    tip,
    (file) => safeName(file) === file,
    current,
    action
  );
  await update.apply(() => !signal?.aborted);
  return '';
}
