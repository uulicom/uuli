// Team commits and merges for a registered worker branch. Git's own conflict
// stages and merge files record a pause, so any Git app can read the same state.
import git from 'isomorphic-git';
import { lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  absent,
  contents,
  indexBytes,
  oidOK,
  registered,
  requireSafe,
  safeName,
  store,
  WorktreeIssue,
  type Entry,
  type IndexRow,
  type Store
} from './git-windows-files.ts';
import { blob, checkReview, checkSaved, filesAt, revision, writeTree } from './git-windows-tree.ts';
import { mergeText } from './git-windows-merge.ts';
import {
  accessIssue,
  applyUpdate,
  branchTip,
  checkFiles,
  interruption,
  recoverUpdate,
  settleUpdate,
  updateLimit
} from './git-windows-update.ts';
import { changes } from './git-stack.ts';
import type { Expected, WindowsTree } from './git-windows.ts';

const same = (a?: Entry, b?: Entry) => a?.mode === b?.mode && a?.oid === b?.oid;
const rows = (files: Map<string, Entry>): IndexRow[] =>
  [...files].map(([path, entry]) => ({ ...entry, path, stage: 0 }));

// Two branches can add names that Windows treats as one, or a file where the
// other has a folder. Name the paths instead of failing on the combined tree.
function collisions(files: Map<string, Entry>) {
  const names = new Map<string, string>();
  const clash = new Set<string>();
  for (const file of files.keys()) {
    const parts = file.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/');
      const spelling = name + (i === parts.length ? '' : '/');
      const known = names.get(name.toLowerCase());
      if (known !== undefined && known !== spelling) clash.add(file);
      else names.set(name.toLowerCase(), spelling);
    }
  }
  return [...clash];
}

// The name is gone when a folder took its place, or when only its letter case
// changed and the disk answers to both spellings.
async function removed(path: string) {
  if (await absent(path)) return true;
  if ((await lstat(path)).isDirectory()) return true;
  const real = await realpath(path);
  return real !== path && real.toLowerCase() === path.toLowerCase();
}

export async function updateTeam(
  repo: Store,
  tree: WindowsTree,
  words: string[],
  signal?: AbortSignal,
  expected?: Expected
) {
  try {
    return await update(repo, tree, words, signal, expected);
  } catch (error) {
    throw accessIssue(error, tree.folder);
  }
}

async function update(
  repo: Store,
  tree: WindowsTree,
  [action, ...args]: string[],
  signal?: AbortSignal,
  { review, refs = {}, modes = {} }: Expected = {}
) {
  const { branch } = tree;
  const { common, cwd, reg } = repo;
  const valid = () => !signal?.aborted;
  const check = async (tip: string) => {
    signal?.throwIfAborted();
    requireSafe(
      (await registered(tree, cwd)) === reg &&
        (await contents(join(reg, 'HEAD'), 1024)).toString().trim() ===
          'ref: refs/heads/' + branch &&
        (await branchTip(repo, branch)) === tip
    );
    for (const name of [
      'locked',
      'rebase-apply',
      'rebase-merge',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD'
    ])
      if (!(await absent(join(reg, name)))) throw new WorktreeIssue('busy');
    for (const [name, oid] of Object.entries(refs))
      if ((await branchTip(repo, safeName(name))) !== oid) throw new WorktreeIssue('stale');
  };

  if (action === 'recovery') {
    requireSafe(!args.length);
    const found = await interruption(repo);
    return found ? JSON.stringify(found) : '';
  }
  if (action === 'resume' || action === 'undo') {
    requireSafe(!args.length);
    await recoverUpdate(repo, action, (head) => ({
      current: (tip = head) => check(tip),
      valid,
      refs: Object.keys(refs)
    }));
    return '';
  }

  await settleUpdate(repo);
  if (action === 'settle') return '';
  const head = await revision(repo);
  await check(head);
  const mergeHead = join(reg, 'MERGE_HEAD');
  const incoming = (await absent(mergeHead))
    ? undefined
    : (await contents(mergeHead, 128)).toString().trim();
  requireSafe(!incoming || (branch.endsWith('/integrated') && oidOK(incoming)));
  const current = async (tip?: string) => {
    await check(tip ?? head);
    if (tip) return review && checkSaved(repo, review);
    requireSafe((await absent(mergeHead)) === !incoming);
    if (review) await checkReview(repo, review);
  };
  const guard = { current, valid, refs: Object.keys(refs) };
  const committed = await filesAt(repo, head);
  const before = await contents(join(reg, 'index'));
  const { files: staged, unmerged } = await repo.staged();
  const objects = store(common, cwd, reg, undefined, false, true);
  const commit = async (next: Map<string, Entry>, parent: string[], message: string) => {
    const oid = await writeTree(objects, next);
    requireSafe(!changes(next, await filesAt(repo, oid)).length);
    const author = {
      name: 'Uuli Worker',
      email: 'worker@uuli.invalid',
      timestamp: Math.floor(Date.now() / 1000),
      timezoneOffset: 0
    };
    return git.writeCommit({
      ...objects.options,
      commit: { tree: oid, parent, message, author, committer: author }
    });
  };

  if (action === 'snapshot') {
    // A merge can resolve to this branch's files with nothing left to save.
    requireSafe((args.length > 0 || incoming) && args.length <= updateLimit);
    const named = new Set(args);
    const pinned = review?.merge?.files;
    if (review) {
      requireSafe(pinned && incoming && args.every((file) => Object.hasOwn(pinned, file)));
      await checkReview(repo, review);
    }
    const left = [...unmerged.keys()].filter((file) => !named.has(file));
    requireSafe(!left.length && (incoming || !unmerged.size));
    // Never commit a staged version the caller did not review.
    if (!incoming) requireSafe(changes(committed, staged).every((file) => named.has(file)));
    const next = new Map(incoming ? staged : committed);
    for (const file of args) {
      signal?.throwIfAborted();
      const path = join(cwd, safeName(file));
      if (await removed(path)) {
        if (pinned && pinned[file] !== null) throw new WorktreeIssue('stale', [file]);
        requireSafe(next.delete(file) || staged.has(file) || unmerged.has(file));
        continue;
      }
      const data = await contents(path);
      // Save the bytes that were checked, never a second read of the file.
      if (pinned && createHash('sha256').update(data).digest('hex') !== pinned[file])
        throw new WorktreeIssue('stale', [file]);
      const oid = await git.writeBlob({ ...objects.options, blob: data });
      // NTFS has no executable bit. Keep the chosen version's, or the one Git records.
      const [, base, ours, theirs] = unmerged.get(file) ?? [];
      const merged = base && ours?.mode === base.mode ? theirs : ours;
      const mode =
        (Object.hasOwn(modes, file) ? modes[file] : undefined) ??
        (merged ?? ours ?? theirs)?.mode ??
        staged.get(file)?.mode ??
        committed.get(file)?.mode ??
        '100644';
      requireSafe(mode === '100644' || mode === '100755');
      next.set(file, { oid, mode });
    }
    const clash = collisions(next);
    if (clash.length) throw new WorktreeIssue('paths', clash);
    const tip = await commit(
      next,
      incoming ? [head, incoming] : [head],
      incoming ? 'Combine worker changes\n' : 'Save isolated worker changes\n'
    );
    const operation = incoming ? 'resolve' : 'snapshot';
    await applyUpdate(
      repo,
      { operation, branch, head, tip, files: [] },
      before,
      indexBytes(rows(next)),
      guard
    );
    return '';
  }

  const [tip] = args;
  requireSafe(
    action === 'merge' && branch.endsWith('/integrated') && args.length === 1 && oidOK(tip)
  );
  if (incoming) throw new WorktreeIssue('busy');
  requireSafe(!unmerged.size && !changes(committed, staged).length);
  const bases = await git.findMergeBase({ ...repo.options, oids: [head, tip] });
  requireSafe(bases.length === 1);
  if (bases[0] === tip) return '';
  const base = await filesAt(repo, bases[0]);
  const theirs = await filesAt(repo, tip);
  const next = new Map(committed);
  const conflicts = new Map<string, (Entry | undefined)[]>();
  for (const file of new Set([...base.keys(), ...theirs.keys()])) {
    signal?.throwIfAborted();
    const was = base.get(file);
    const ours = committed.get(file);
    const other = theirs.get(file);
    if (same(was, other) || same(ours, other)) continue;
    if (same(ours, was)) {
      if (other) next.set(file, other);
      else next.delete(file);
      continue;
    }
    const sides = [undefined, was, ours, other];
    if (!ours || !other) {
      // One branch deleted what the other changed. Keep the changed file here.
      next.set(file, (ours ?? other)!);
      conflicts.set(file, sides);
      continue;
    }
    const mode = was && ours.mode === was.mode ? other.mode : ours.mode;
    if (ours.oid === other.oid || ours.oid === was?.oid || other.oid === was?.oid) {
      next.set(file, { mode, oid: ours.oid === was?.oid ? other.oid : ours.oid });
      if (!was && ours.mode !== other.mode) conflicts.set(file, sides);
      continue;
    }
    const merged = mergeText(
      was ? await blob(repo, was.oid) : Buffer.alloc(0),
      await blob(repo, ours.oid),
      await blob(repo, other.oid),
      tip
    );
    if (!merged) next.set(file, ours);
    else {
      const oid = await git.writeBlob({ ...objects.options, blob: merged.data });
      next.set(file, { mode, oid });
    }
    if (!merged?.clean) conflicts.set(file, sides);
  }
  const clash = collisions(next);
  if (clash.length) throw new WorktreeIssue('paths', clash);
  const files = changes(committed, next).map((path) => ({
    path,
    before: committed.get(path) ?? null,
    after: next.get(path) ?? null
  }));
  requireSafe(files.length <= updateLimit);
  await checkFiles(repo, files, (file) => requireSafe(safeName(file) === file));
  const paused = conflicts.size > 0;
  const index = rows(next).filter((row) => !conflicts.has(row.path));
  for (const [path, sides] of conflicts)
    sides.forEach((entry, stage) => entry && index.push({ ...entry, path, stage }));
  await applyUpdate(
    repo,
    {
      operation: paused ? 'conflict' : 'merge',
      branch,
      head,
      tip: paused ? null : await commit(next, [head, tip], 'Combine worker changes\n'),
      ...(paused ? { incoming: tip } : {}),
      files
    },
    before,
    indexBytes(index),
    guard
  );
  return [...conflicts.keys()].map((file) => file + '\0').join('');
}
