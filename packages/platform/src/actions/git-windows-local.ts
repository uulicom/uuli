import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import git from 'isomorphic-git';
import { markNewWindowsCheckout } from './worktree-indexing.ts';
import { diff } from './git-windows-diff.ts';
import {
  blob,
  changes,
  checkReview,
  filesAt,
  ignored,
  revision,
  snapshot,
  stages
} from './git-windows-tree.ts';
import {
  absent,
  contents,
  directories,
  folder,
  forward,
  fresh,
  oidOK,
  registered,
  requireSafe,
  safeName,
  store,
  WorktreeIssue,
  type Store
} from './git-windows-files.ts';
import { discard, manifest, relink, treeIdentity } from './git-windows-clean.ts';
import { holdsLocks, releaseLocks, takeLock } from './git-windows-lock.ts';
import { abandonUpdate, accessIssue, settleUpdate } from './git-windows-update.ts';
import type { CheckoutReview, Expected, WindowsTree, GitMode } from './git-windows.ts';

const teamBranch = /^uuli\/[a-z0-9_-]{1,32}\/[a-z0-9_-]{1,32}$/;
async function create(tree: WindowsTree, source: Store, sha: string) {
  const name = basename(tree.folder);
  requireSafe(oidOK(sha) && (await revision(source, sha)) === sha);
  // Validate the source index before creating anything. A sparse checkout
  // must not silently expand to a full working copy during a handoff.
  requireSafe(await absent(join(source.reg, 'info', 'sparse-checkout')));
  await source.index();
  const files = await filesAt(source, sha);
  const parent = await directories(tree.common, 'worktrees');
  const reg = join(parent, name);
  const parts = tree.branch.split('/');
  const leaf = parts.pop()!;
  const refs = await directories(tree.common, 'refs/heads/' + parts.join('/'));
  const ref = join(refs, leaf);
  requireSafe((await absent(ref)) && (await absent(ref + '.lock')) && (await absent(reg)));
  requireSafe(!(await git.listBranches(source.options)).includes(tree.branch));
  await mkdir(tree.folder);
  await folder(tree.folder);
  await markNewWindowsCheckout(tree.folder);
  await mkdir(reg);
  const marker = join(tree.folder, '.git');
  await fresh(join(reg, 'locked'), 'Initializing Uuli worktree\n');
  await fresh(join(reg, 'commondir'), '../..\n');
  await fresh(join(reg, 'gitdir'), forward(marker) + '\n');
  await fresh(marker, 'gitdir: ' + forward(reg) + '\n');
  await fresh(join(reg, 'HEAD'), 'ref: refs/heads/' + tree.branch + '\n');
  const repo = store(tree.common, tree.folder, reg, undefined, true);
  await repo.index(async (index) => {
    for (const [file, entry] of files) {
      const parts = file.split('/');
      const leaf = parts.pop()!;
      const dir = parts.length ? await directories(tree.folder, parts.join('/')) : tree.folder;
      await fresh(join(dir, leaf), await blob(source, entry.oid));
      index.set(file, entry);
    }
  });
  await fresh(ref, sha + '\n');
  await rm(join(await folder(reg), 'locked'));
  return '';
}

const cleanupName = 'uuli-cleanup';
const cleaning = new Set<string>();
// A cleanup that stopped left its own locks behind. Nobody else would clear them.
async function settleCleanup(tree: WindowsTree, reg: string) {
  const dir = join(reg, cleanupName);
  if (cleaning.has(reg)) throw new WorktreeIssue('busy');
  if (await absent(dir)) return;
  await releaseLocks(tree.common, dir);
  await rm(await folder(dir), { recursive: true });
}

// Hold every lock Git would need to change this checkout or its branch, so no
// other Git tool can start while the files go.
async function reserve(tree: WindowsTree, reg: string) {
  const dir = join(reg, cleanupName);
  const { common, branch } = tree;
  await mkdir(dir);
  const held = async () => {
    if (!(await absent(join(reg, 'locked'))) || !(await holdsLocks(common, dir)))
      throw new WorktreeIssue('busy');
  };
  try {
    const parts = branch.split('/');
    const leaf = parts.pop()!;
    const refs = await directories(common, ['refs', 'heads', ...parts].join('/'));
    await takeLock(common, dir, 'branch.lock', join(refs, leaf + '.lock'));
    await takeLock(common, dir, 'HEAD.lock', join(reg, 'HEAD.lock'));
    await takeLock(common, dir, 'index.lock', join(reg, 'index.lock'));
    await held();
  } catch (e) {
    await settleCleanup(tree, reg);
    throw e;
  }
  return held;
}

// Take the registration out of Git's sight in one step, then look at what came
// along. A lock that isn't ours means Git got in first, so it goes back.
async function retire(tree: WindowsTree, reg: string, held: () => Promise<void>) {
  await held();
  const ids = await Promise.all(
    ['index.lock', 'HEAD.lock'].map((name) => treeIdentity(join(reg, name)))
  );
  const gone = join(tree.common, 'uuli-removed-' + randomUUID());
  // The branch outlives its checkout, so give it back while its record is here.
  await releaseLocks(tree.common, join(reg, cleanupName), (name) => name === 'branch.lock');
  await held();
  await rename(reg, gone);
  const locks = (await readdir(gone)).filter((name) => name.endsWith('.lock') || name === 'locked');
  const now = await Promise.all(
    ['index.lock', 'HEAD.lock'].map((name) => treeIdentity(join(gone, name)))
  );
  if (locks.length !== 2 || now.some((id, i) => !id || id !== ids[i])) {
    await rename(gone, reg);
    throw new WorktreeIssue('busy');
  }
  await rm(gone, { recursive: true, maxRetries: 3, retryDelay: 100 });
}

async function remove(
  tree: WindowsTree,
  trashed: boolean,
  force: boolean,
  review?: CheckoutReview
) {
  const reg = await registered(tree, tree.folder, trashed);
  requireSafe(reg !== tree.common);
  const repo = store(tree.common, tree.folder, reg);
  await settleCleanup(tree, reg);
  if (trashed) {
    requireSafe(await absent(tree.folder));
    await abandonUpdate(repo);
  } else await settleUpdate(repo);
  const held = await reserve(tree, reg);
  cleaning.add(reg);
  try {
    requireSafe(
      (await contents(join(reg, 'HEAD'), 8192)).toString().trim() ===
        'ref: refs/heads/' + tree.branch
    );
    if (!trashed) await removeFiles(tree, repo, force, held, review);
    requireSafe((await absent(tree.folder)) && (await registered(tree, tree.folder, true)) === reg);
    await retire(tree, reg, held);
  } finally {
    cleaning.delete(reg);
    if (!(await absent(reg))) await settleCleanup(tree, reg);
  }
  return '';
}

async function removeFiles(
  tree: WindowsTree,
  repo: Store,
  force: boolean,
  held: () => Promise<void>,
  review?: CheckoutReview
) {
  const { reg } = repo;
  await folder(tree.folder);
  const rows = await changes(repo, true);
  requireSafe(rows.every((line) => ' !?'.includes(line[0]) && (force || line[0] === '!')));
  requireSafe((await registered(tree, tree.folder)) === reg);
  // Edits go only when the person saw them.
  requireSafe(!force || review);
  const reviewed = review ?? { head: await revision(repo), rows, identities: {} };
  await checkReview(repo, reviewed);
  await held();
  // Windows refuses to move a folder while an app holds a file inside it.
  // Move first, so a locked file can never leave a half-deleted checkout.
  const leaving = tree.folder + '.uuli-removing';
  requireSafe(await absent(leaving));
  try {
    await rename(tree.folder, leaving);
  } catch (e) {
    throw accessIssue(e, tree.folder);
  }
  try {
    // An app can save right up to the move. Nothing finds these files by their
    // old name now, so check that they are still the ones reviewed. List them
    // first, so a save during the check counts as newer too.
    const files = await manifest(leaving);
    await checkReview(store(tree.common, leaving, reg), reviewed);
    await held();
    await discard(leaving, files);
  } catch (e) {
    // Put back whatever is left under its own name for another review.
    try {
      await relink(leaving, 'gitdir: ' + forward(reg) + '\n');
      await rename(leaving, tree.folder);
    } catch {
      throw new WorktreeIssue('moved', [basename(leaving)]);
    }
    throw accessIssue(e, leaving);
  }
}

// Match the guest history reader. Only branch names and revisions are
// emitted. Never follow other worktrees' gitdir pointers or reveal their paths.
async function worktrees(repo: Store) {
  const refs = [''];
  const root = join(repo.common, 'worktrees');
  if (!(await absent(root))) {
    for (const name of await readdir(await folder(root))) {
      refs.push(join(root, safeName(name)));
    }
  }
  const rows: string[] = [];
  for (const dir of refs) {
    const checkout = store(repo.common, repo.cwd, dir ? await folder(dir) : repo.common);
    const oid = await revision(checkout);
    const branch = await git.currentBranch({ ...checkout.options, fullname: true });
    rows.push('HEAD ' + oid, branch ? 'branch ' + safeName(branch) : 'detached', '');
  }
  return rows.join('\0') + '\0';
}

async function inspect(repo: Store, args: string[]) {
  const [verb, ...rest] = args;
  if (verb === 'rev-parse' && rest[0] === '--verify')
    return (await revision(repo, rest.at(-1))) + '\n';
  if (verb === 'status' && rest.includes('--porcelain=v1')) {
    const rows = await changes(
      repo,
      rest.includes('--ignored=matching') || rest.includes('--ignored')
    );
    if (rest.includes('--branch'))
      rows.unshift('## ' + ((await git.currentBranch(repo.options)) ?? 'HEAD'));
    return rows.map((row) => row + (rest.includes('-z') ? '\0' : '\n')).join('');
  }
  if (verb === 'merge-base' && rest[0] === '--is-ancestor') {
    const ancestor = await revision(repo, rest[1]);
    const oid = await revision(repo, rest[2]);
    requireSafe(
      oid === ancestor || (await git.isDescendent({ ...repo.options, oid, ancestor, depth: -1 }))
    );
    return '';
  }
  if (verb === 'check-ignore' && rest[0] === '--') {
    const index = await repo.index();
    const lines: string[] = [];
    for (const path of rest.slice(1))
      if (!index.has(path) && (await ignored(repo, path))) lines.push(path + '\n');
    return lines.join('');
  }
  if (verb === 'for-each-ref') {
    const rows: string[] = [];
    for (const remote of [undefined, 'origin']) {
      for (const branch of await git.listBranches({ ...repo.options, remote })) {
        if (rows.length === 500) break;
        const ref = (remote ? 'refs/remotes/origin/' : 'refs/heads/') + safeName(branch);
        rows.push(ref + ' ' + (await revision(repo, ref)) + '\n');
      }
    }
    return rows.join('');
  }
  if (verb === 'worktree' && rest.join(' ') === 'list --porcelain -z') return worktrees(repo);
  if (verb === 'ls-tree' && rest.length === 3 && rest[1] === '--') {
    const file = safeName(rest[2]);
    const entry = (await filesAt(repo, rest[0])).get(file);
    return entry ? entry.mode + ' blob ' + entry.oid + '\t' + file + '\n' : '';
  }
  if (verb === 'log') {
    const base = rest.find((s) => s.endsWith('..HEAD'))?.slice(0, -6);
    requireSafe(base && oidOK(base));
    const lines: string[] = [];
    for (const { oid, commit } of await git.log({ ...repo.options, depth: 100 })) {
      if (oid === base) break;
      if (!(await git.isDescendent({ ...repo.options, oid: base, ancestor: oid, depth: -1 })))
        lines.push(oid + '\t' + commit.message.split(/\r?\n/)[0] + '\n');
    }
    return lines.join('');
  }
  if (verb === 'ls-files' && rest.join(' ') === '--stage -z') return stages(repo);
  if (verb === 'ls-files' && rest.slice(0, 3).join(' ') === '--stage -z --' && rest.length === 4) {
    const file = safeName(rest[3]);
    const { files, unmerged } = await repo.staged();
    return [files.get(file), ...(unmerged.get(file) ?? []).slice(1)]
      .map((entry, stage) =>
        entry ? entry.mode + ' ' + entry.oid + ' ' + stage + '\t' + file + '\0' : ''
      )
      .join('');
  }
  if (verb === 'ls-files' && rest.includes('--others'))
    return (await changes(repo))
      .filter((line) => line.startsWith('?? '))
      .map((line) => line.slice(3) + '\0')
      .join('');
  return null;
}

export async function localGit(
  tree: WindowsTree,
  cwd: string,
  args: string[],
  mode: GitMode,
  scratch?: string,
  prefix?: number,
  signal?: AbortSignal,
  expected?: Expected
) {
  const { source, folder: dest, common, branch } = tree;
  requireSafe(cwd === source || cwd === dest);
  await folder(cwd);
  const reg = await registered(tree, cwd);
  const words = [...args];
  while (
    ['--git-dir=.git', '--work-tree=.', '--literal-pathspecs', '--no-replace-objects'].includes(
      words[0]
    )
  )
    words.shift();
  if (mode === 'snapshot') {
    requireSafe(
      scratch &&
        dirname(scratch) === (await realpath(tmpdir())) &&
        /^uuli-tree-[a-zA-Z0-9]{6}$/.test(basename(scratch))
    );
    await folder(scratch);
    requireSafe(words.shift() === '-c' && words.shift() === 'core.splitIndex=false');
    return snapshot(store(common, cwd, reg, scratch), words, scratch);
  }
  const repo = store(common, cwd, reg);
  if (mode === 'worker') {
    requireSafe(
      cwd === dest &&
        dest !== source &&
        reg !== common &&
        teamBranch.test(branch) &&
        basename(await folder(dirname(dest))) === 'Uuli Worktrees'
    );
    await settleCleanup(tree, reg);
    const { updateTeam } = await import('./git-windows-team.ts');
    return updateTeam(repo, tree, words, signal, expected);
  }
  if (words[0] === 'diff' && mode === 'inspect' && teamBranch.test(branch)) {
    if (words.includes('--diff-filter=U')) {
      const { unmerged } = await repo.staged();
      return [...unmerged.keys()].map((file) => file + '\0').join('');
    }
    const at = words.indexOf('HEAD');
    if (at > 0 && at < words.indexOf('--')) words[at] = await revision(repo);
  }
  if (mode === 'inspect' || (mode === 'create' && ['rev-parse', 'status'].includes(words[0]))) {
    const result =
      words[0] === 'diff' ? await diff(repo, words.slice(1), prefix) : await inspect(repo, words);
    if (result === null) return null;
    if (prefix !== undefined) return result.slice(0, prefix);
    // A large merge can name thousands of files. Reading them is still bounded.
    requireSafe(result.length <= (teamBranch.test(branch) ? 64 * 1024 * 1024 : 256 * 1024));
    return mode === 'inspect' ? result : result.trim();
  }
  const name = basename(dest);
  requireSafe(
    cwd === source &&
      dest !== source &&
      basename(await folder(dirname(dest))) === 'Uuli Worktrees' &&
      /^[a-zA-Z0-9_-]{1,48}-[a-f0-9]{12}$/.test(name) &&
      (teamBranch.test(branch) ||
        branch === 'uuli/' + name ||
        /^feat\/[a-z0-9][a-z0-9-]{0,62}$/.test(branch))
  );
  const same = (...expected: string[]) =>
    expected.length === args.length && expected.every((word, i) => word === args[i]);
  if (mode === 'create') {
    requireSafe(
      same('worktree', 'add', '--quiet', '--no-track', '-b', branch, '--', dest, args[8])
    );
    return create(tree, repo, args[8]);
  }
  requireSafe(mode === 'remove' || mode === 'unregister');
  const force = mode === 'remove' && same('worktree', 'remove', '--force', '--', dest);
  requireSafe(force || same('worktree', 'remove', '--', dest));
  return remove(tree, mode === 'unregister', force, expected?.review);
}
