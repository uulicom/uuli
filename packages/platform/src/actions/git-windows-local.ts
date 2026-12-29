import { basename, dirname, join } from 'node:path';
import { mkdir, readdir, lstat, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import git from 'isomorphic-git';
import { markNewWindowsCheckout } from './worktree-indexing.ts';
import { diff } from './git-windows-diff.ts';
import { blob, changes, filesAt, ignored, revision, snapshot } from './git-windows-tree.ts';
import {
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
  type Store
} from './git-windows-files.ts';
import type { WindowsTree, GitMode } from './git-windows.ts';

const teamBranch = /^uuli\/[a-z0-9_-]{1,32}\/[a-z0-9_-]{1,32}$/;
async function absent(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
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

async function remove(tree: WindowsTree, trashed: boolean, force: boolean) {
  const reg = await registered(tree, tree.folder, trashed);
  requireSafe(
    reg !== tree.common &&
      (await absent(join(reg, 'locked'))) &&
      (await contents(join(reg, 'HEAD'), 8192)).toString().trim() ===
        'ref: refs/heads/' + tree.branch
  );
  if (trashed) requireSafe(await absent(tree.folder));
  else {
    await folder(tree.folder);
    const rows = await changes(store(tree.common, tree.folder, reg), true);
    requireSafe(rows.every((line) => ' !?'.includes(line[0]) && (force || line[0] === '!')));
    requireSafe(
      (await registered(tree, tree.folder)) === reg && (await absent(join(reg, 'locked')))
    );
    await rm(tree.folder, { recursive: true });
  }
  requireSafe((await absent(tree.folder)) && (await registered(tree, tree.folder, true)) === reg);
  await rm(reg, { recursive: true });
  return '';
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
  signal?: AbortSignal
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
    const { updateTeam } = await import('./git-windows-team.ts');
    return updateTeam(repo, tree, words, signal);
  }
  if (words[0] === 'diff' && mode === 'inspect' && teamBranch.test(branch)) {
    if (words.includes('--diff-filter=U')) {
      // Local merges return conflicts without leaving a partial index.
      requireSafe(await absent(join(reg, 'MERGE_HEAD')));
      return '';
    }
    const at = words.indexOf('HEAD');
    if (at > 0 && at < words.indexOf('--')) words[at] = await revision(repo);
  }
  if (mode === 'inspect' || (mode === 'create' && ['rev-parse', 'status'].includes(words[0]))) {
    const result =
      words[0] === 'diff' ? await diff(repo, words.slice(1), prefix) : await inspect(repo, words);
    if (result === null) return null;
    if (prefix !== undefined) return result.slice(0, prefix);
    requireSafe(result.length <= 256 * 1024);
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
  return remove(tree, mode === 'unregister', force);
}
