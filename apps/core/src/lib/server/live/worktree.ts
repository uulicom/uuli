// Worktree setup uses only folder settings and the selected local Git revision.
// docs/decisions/2026-12-17_isolated-worktrees.md
import { changeCounts, type ChangeCounts, type Removal } from '../../end-review.ts';
import { selectionKey, switching } from '../hosts/selection.ts';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { copyFile, mkdtemp, writeFile, readdir, lstat, rm } from 'node:fs/promises';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import {
  isUnavailable,
  run,
  runGrouped,
  trashFiles,
  checkoutName,
  checkoutSlug,
  registrationName,
  markWorktreeRoot,
  linuxWorktreeAvailable,
  linuxWorktreeCommand,
  windowsWorktreeAvailable,
  windowsWorktreeGit,
  os,
  machine
} from '@uuli/platform';
import { nativeEnvironment } from '../developer-env.ts';
import { inside, titlesOnlyAt } from './scope.ts';
import { checkoutIdentity, matchesCheckoutIdentity } from './checkout-identity.ts';
import type { CheckoutSelection } from '../../chats/checkout.ts';
import { bringEdits, moveEdits, isSelection, reviewedFiles } from './checkout-review.ts';
import { gitFileName, gitLinkPath } from './worktree-paths.ts';
import { validRef } from './repo.ts';
import { previousTreesKey, treeKey, connectorKey, checkoutSettings } from '../folder-defaults.ts';
import { readHome } from '../homes.ts';
import { boxMissing, SANDBOX_EXEC } from './box.ts';
import { recordDone, recordStart, newId, steps } from './journal.ts';
import { addable } from './write-scope.ts';
import {
  reserveCheckout,
  sharedCheckout,
  sharingSession,
  sessionOf,
  startSession,
  setCommandsFine,
  setFetchesFine,
  setSessionSaving,
  setPreset,
  forMode,
  type Session,
  stopSessions,
  checkoutLocks,
  recentTrees,
  purposeOf,
  type Checkout
} from './session.ts';
import { record } from '../diagnostics.ts';
import { chatChoiceKey } from '../chat-models.ts';
import type { ChatChoice } from '../../chats/models.ts';
import { settledPull } from '../../chats/pull-status.ts';
import { commandsRunning } from './guard.ts';

export type Worktree = {
  source: string;
  common: string;
  folder: string;
  branch: string;
  initial?: string;
  identity?: { folder: string; common: string };
  base?: 'main' | 'local' | 'head' | 'branch';
  baseRef?: string;
  parentBranch?: string;
  companions?: Worktree[];
  cargoTarget?: string;
  copied?: string[];
};
export type StartMode = 'current' | 'head' | 'main' | 'local' | 'resume' | 'branch';

const failure = (message: string) => ({ ok: false as const, message });
const missing =
  'Uuli couldn’t verify this worktree. Check the project and branch or start a new worktree.';
const directory = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync(path) === path;
const location = () => join(realpathSync(readHome()!), 'Uuli Worktrees');

function registrationValue(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.nlink !== 1 || info.size > 8192 || realpathSync(path) !== path)
    return '';
  return readFileSync(path, 'utf8').replace(/\r?\n$/, '');
}

function markerTarget(marker: string) {
  const value = registrationValue(marker);
  return value.startsWith('gitdir: ') ? gitLinkPath(value.slice('gitdir: '.length)) : null;
}

function identifies(reg: string, marker: string, common: string) {
  return (
    dirname(reg) === join(common, 'worktrees') &&
    directory(reg) &&
    gitLinkPath(registrationValue(join(reg, 'gitdir'))) === marker &&
    registrationValue(join(reg, 'commondir')).replaceAll(sep, '/') === '../..'
  );
}

// The project selected in folder settings can itself be a linked checkout.
export function commonDir(source: string) {
  const marker = join(source, '.git');
  if (directory(marker)) return marker;
  const reg = markerTarget(marker);
  if (!reg) return null;
  const common = dirname(dirname(reg));
  if (basename(common) !== '.git' || !directory(common) || !identifies(reg, marker, common))
    return null;
  return common;
}

// This is a hint for the picker. Git verifies the chosen commit again at start.
export async function preferredBase(
  source: string,
  access: AccessChoice,
  tips?: { local?: string; main?: string }
): Promise<'main' | 'local' | 'head'> {
  try {
    const repo = addable(source, access);
    if (!repo.ok || repo.kind !== 'code') return 'head';
    const common = commonDir(repo.path);
    if (!common || !addable(dirname(common), access).ok) return 'head';
    const packed = join(common, 'packed-refs');
    const info = lstatSync(packed, { throwIfNoEntry: false });
    const refs = info?.isFile() && info.size <= 4_000_000 ? readFileSync(packed, 'utf8') : '';
    const hashes: { main?: string; local?: string } = {};
    let choice: 'main' | 'local' | 'head' = 'head';
    for (const [key, name] of [
      ['main', 'refs/remotes/origin/main'],
      ['local', 'refs/heads/main']
    ] as const) {
      const ref = join(common, name);
      const loose = lstatSync(ref, { throwIfNoEntry: false });
      if (!loose?.isFile() && !refs.includes(' ' + name + '\n')) continue;
      if (choice === 'head') choice = key;
      const sha =
        loose?.isFile() && loose.size <= 128 && realpathSync(ref) === ref
          ? readFileSync(ref, 'utf8').trim()
          : refs
              .split('\n')
              .find((line) => line.endsWith(' ' + name))
              ?.split(' ')[0];
      if (sha && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
        hashes[key] = sha;
        if (tips) tips[key] = sha.slice(0, 10);
      }
    }
    // Only prefer local commits when they include the last fetched tip.
    if (hashes.local && hashes.main && hashes.main !== hashes.local && !worktreeMissing()) {
      const tree = { source: repo.path, folder: repo.path, common, branch: 'uuli/read' };
      const result = await git(
        tree,
        repo.path,
        ['merge-base', '--is-ancestor', hashes.main, hashes.local],
        'inspect'
      );
      if (result === '') return 'local';
    }
    return choice;
  } catch {
    // No readable main ref. Show the explicit current commit option.
  }
  return 'head';
}

// Check both halves of the Git link before trusting this checkout's current branch.
// A detached HEAD still identifies a valid checkout. Only branch-bound callers
// may use linked() to authorize operations on the originally registered branch.
export function linkedCheckout(tree: Worktree): { branch?: string } | false {
  try {
    const { source, folder } = tree;
    if (
      !readHome() ||
      dirname(folder) !== location() ||
      !directory(folder) ||
      (tree.identity &&
        (!matchesCheckoutIdentity(folder, tree.identity.folder) ||
          !matchesCheckoutIdentity(tree.common, tree.identity.common))) ||
      commonDir(source) !== tree.common
    )
      return false;
    const marker = join(folder, '.git');
    const reg = registration(tree);
    if (markerTarget(marker) !== reg || !identifies(reg, marker, tree.common)) return false;
    const value = (name: string) => registrationValue(join(reg, name));
    const head = value('HEAD');
    const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
    if (branch) return { branch };
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return false;
    for (const kind of ['rebase-merge', 'rebase-apply']) {
      // Git may remove rebase metadata between reading HEAD and reading head-name.
      try {
        if (!directory(join(reg, kind))) continue;
        const name = /^refs\/heads\/(.+)$/.exec(value(join(kind, 'head-name')))?.[1];
        if (name) return { branch: name };
      } catch {
        continue;
      }
    }
    return {};
  } catch {
    return false;
  }
}

export function linkedBranch(tree: Worktree) {
  const checkout = linkedCheckout(tree);
  return (checkout && checkout.branch) || false;
}

export function linked(tree: Worktree) {
  return linkedBranch(tree) === tree.branch;
}

// Only Git itself may write the managed checkout and its registration. This profile is never used
// for chat commands. Disable hooks, external programs, network and global Git configuration.
type GitMode = 'worker' | 'snapshot' | 'create' | 'inspect' | 'unregister' | 'remove';
const profile = (mode: GitMode) => `(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (literal "/dev/null"))
${mode === 'snapshot' ? '(allow file-write* (subpath (param "SCRATCH")) (subpath (param "OBJECTS")))' : ''}
${mode === 'unregister' || mode === 'remove' ? '(allow file-write* (subpath (param "REG")))' : ''}
${mode === 'remove' ? '(allow file-write* (subpath (param "DEST")))' : ''}
${
  mode === 'create'
    ? `(allow file-write* (subpath (param "DEST"))
  (literal (param "WORKTREES")) (subpath (param "REG"))
  (literal (param "HEADS")) (literal (param "LOGS"))
  (literal (param "WORKER_HEADS")) (literal (param "WORKER_LOGS"))
  (literal (param "REF")) (literal (param "LOCK")) (literal (param "LOG")))`
    : ''
}
${
  mode === 'worker'
    ? // Packing refs can remove the empty directories above this branch.
      `(allow file-write-create (literal (param "HEADS")) (literal (param "WORKER_HEADS"))
  (literal (param "LOGS")) (literal (param "WORKER_LOGS")))
(allow file-write* (subpath (param "REG")) (subpath (param "DEST"))
  (subpath (param "OBJECTS")) (literal (param "REF")) (literal (param "LOCK")) (literal (param "LOG")))`
    : ''
}
(deny process-exec*)
(allow process-exec* (literal "/usr/bin/git")
  (regex #"^/Applications/Xcode[^/]*[.]app/Contents/Developer/usr/(bin|libexec/git-core)/git$")
  (regex #"^/Library/Developer/CommandLineTools/usr/(bin|libexec/git-core)/git$"))`;

export function worktreeMissing() {
  if (os === 'win32') return !windowsWorktreeAvailable();
  return os === 'linux' ? !linuxWorktreeAvailable() : !!boxMissing();
}

export async function macGitPath() {
  const tool = await run('/usr/bin/xcrun', ['--find', 'git'], {
    timeoutMs: 5000,
    env: { PATH: '/usr/bin:/bin' }
  });
  const gitPath = tool.stdout.trim();
  if (
    !tool.ok ||
    !/^\/(?:Applications\/Xcode[^/]*\.app\/Contents\/Developer|Library\/Developer\/CommandLineTools)\/usr\/bin\/git$/.test(
      gitPath
    )
  )
    return null;
  return gitPath;
}

export async function checkoutGuidance() {
  if (os === 'darwin' && !(await macGitPath()))
    return 'Install or update the Xcode Command Line Tools for Git, then refresh.';
  if (os === 'linux' && worktreeMissing())
    return 'Check that Git and Python 3 are installed, then refresh. Isolated copies need both on Linux.';
  if (worktreeMissing())
    return 'This copy of Uuli can’t isolate a Git project here. Try the desktop app with file access enabled.';
  return 'Check that the Git folder is in its original location and has a local commit. Then refresh.';
}

// Git metadata can live under a user-controlled project. Resolve only ordinary
// local directories before granting the sandbox any worker write locations.
function workerMetadataSafe(tree: Worktree) {
  try {
    const root = tree.common;
    if (!directory(join(root, 'objects'))) return false;
    const reg = registration(tree);
    const refs = ['refs/heads', 'logs/refs/heads'].map((dir) => join(root, dir, tree.branch));
    for (const path of [reg, ...refs]) {
      for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
        if (parent === dirname(parent) || !inside(root, parent)) return false;
        if (lstatSync(parent, { throwIfNoEntry: false }) && !directory(parent)) return false;
      }
    }
    if (lstatSync(reg, { throwIfNoEntry: false }) && !directory(reg)) return false;
    for (const path of [...refs, join(reg, 'index'), join(reg, 'MERGE_HEAD')]) {
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (info && (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function macWorktreeCommand(tree: Worktree, mode: GitMode, scratch?: string) {
  const gitPath = await macGitPath();
  if (!gitPath) return null;
  const root = tree.common;
  const heads = join(root, 'refs', 'heads');
  const logs = join(root, 'logs', 'refs', 'heads');
  const params = {
    ...(scratch ? { SCRATCH: scratch } : {}),
    OBJECTS: join(root, 'objects'),
    WORKER_HEADS: dirname(join(heads, tree.branch)),
    WORKER_LOGS: dirname(join(logs, tree.branch)),
    DEST: tree.folder,
    WORKTREES: join(root, 'worktrees'),
    REG: registration(tree),
    HEADS: join(heads, tree.branch.startsWith('feat/') ? 'feat' : 'uuli'),
    LOGS: join(logs, tree.branch.startsWith('feat/') ? 'feat' : 'uuli'),
    REF: join(heads, tree.branch),
    LOCK: join(heads, tree.branch + '.lock'),
    LOG: join(logs, tree.branch)
  };
  return [
    SANDBOX_EXEC,
    '-p',
    profile(mode),
    ...Object.entries(params).flatMap(([k, v]) => ['-D', k + '=' + v]),
    gitPath
  ];
}

async function git(
  tree: Worktree,
  cwd: string,
  args: string[],
  mode: GitMode = 'create',
  scratch?: string,
  prefix?: number,
  signal?: AbortSignal,
  input?: string
) {
  const worker = workerBranch.test(tree.branch);
  if (worker && !workerMetadataSafe(tree)) return null;
  if (os === 'win32') return windowsWorktreeGit(tree, cwd, args, mode, scratch, prefix, signal);
  const command =
    os === 'linux'
      ? linuxWorktreeCommand(tree, args, mode, scratch)
      : await macWorktreeCommand(tree, mode, scratch);
  if (!command) return null;
  const [file, ...options] = command;
  // The normal runner retains the tail. Patches need their headers and first hunks.
  let start = '';
  const result = await runGrouped(
    file,
    [
      ...options,
      '--no-pager',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'submodule.recurse=false',
      '-c',
      'core.sparseCheckout=false',
      ...args
    ],
    {
      cwd,
      signal,
      ms: 120_000,
      input,
      keep: worker && mode === 'inspect' ? 16 * 1024 * 1024 : undefined,
      observe:
        prefix === undefined
          ? undefined
          : (chunk) => {
              if (start.length < prefix) start += chunk.slice(0, prefix - start.length);
            },
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/var/empty',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_NO_LAZY_FETCH: '1',
        ...(worker ? { GIT_NO_REPLACE_OBJECTS: '1' } : {}),
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        ...(scratch ? { GIT_INDEX_FILE: join(scratch, 'index') } : {}),
        ...(mode === 'worker'
          ? {
              GIT_AUTHOR_NAME: 'Uuli Worker',
              GIT_AUTHOR_EMAIL: 'worker@uuli.invalid',
              GIT_COMMITTER_NAME: 'Uuli Worker',
              GIT_COMMITTER_EMAIL: 'worker@uuli.invalid',
              GIT_MERGE_AUTOEDIT: 'no'
            }
          : {}),
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C'
      }
    }
  );

  if (!result.started || result.code !== 0 || result.timedOut) return null;
  if (prefix !== undefined) return start;
  if (result.printed > result.out.length) return null;
  return mode === 'inspect' || mode === 'snapshot' ? result.out : result.out.trim();
}

// Keep inspection in this checkout even when it sits inside a larger repository.
export function inspectProjectGit(folder: string, common: string, args: string[]) {
  return git(
    { source: folder, folder, common, branch: 'uuli/read' },
    folder,
    ['--git-dir=.git', '--work-tree=.', '--literal-pathspecs', ...args],
    'inspect'
  );
}

// A handoff can update only a registered worker branch. None of these
// operations accepts a Git subcommand, destination, message or option from a model.
export type WorkerOperation =
  | { action: 'status' | 'conflicts' }
  | { action: 'index'; file: string }
  | { action: 'add' | 'commit'; paths: string[] }
  | { action: 'merge' | 'changes'; commit: string };
export async function workerGit(tree: Worktree, operation: WorkerOperation, signal?: AbortSignal) {
  if (!workerBranch.test(tree.branch) || !tree.identity || !linked(tree) || signal?.aborted)
    return null;
  const inspect = (args: string[]) =>
    git(tree, tree.folder, [...checkoutArgs, ...args], 'inspect', undefined, undefined, signal);
  const update = (args: string[], input?: string) =>
    git(
      tree,
      tree.folder,
      [
        ...checkoutArgs,
        '-c',
        'commit.gpgsign=false',
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        '-c',
        'merge.autoStash=false',
        '-c',
        'rerere.enabled=false',
        '-c',
        'merge.verifySignatures=false',
        ...args
      ],
      'worker',
      undefined,
      undefined,
      signal,
      input
    );
  switch (operation.action) {
    case 'index':
      return gitFileName(operation.file) &&
        !operation.file.split('/').some((part) => part.toLowerCase() === '.git')
        ? inspect(['ls-files', '--stage', '-z', '--', operation.file])
        : null;
    case 'status':
      return inspect([
        'status',
        '--porcelain=v1',
        '--no-renames',
        '-z',
        '--untracked-files=all',
        '--ignore-submodules=none'
      ]);
    case 'conflicts':
      return inspect([
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--name-only',
        '--diff-filter=U',
        '-z',
        '--'
      ]);
    case 'changes':
      return treeOid.test(operation.commit)
        ? inspect([
            'diff',
            '--no-ext-diff',
            '--no-textconv',
            '--no-renames',
            '--numstat',
            '-z',
            operation.commit,
            'HEAD',
            '--'
          ])
        : null;
    case 'add':
      return operation.paths.length &&
        operation.paths.every(
          (file) =>
            gitFileName(file) && !file.split('/').some((part) => part.toLowerCase() === '.git')
        )
        ? update(
            ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
            operation.paths.join('\0') + '\0'
          )
        : null;
    case 'commit':
      if (os === 'win32')
        return git(
          tree,
          tree.folder,
          ['snapshot', ...operation.paths],
          'worker',
          undefined,
          undefined,
          signal
        );
      return update([
        'commit',
        '--quiet',
        '--no-verify',
        '--no-gpg-sign',
        '-m',
        'Save isolated worker changes'
      ]);
    case 'merge':
      if (os === 'win32')
        return git(
          tree,
          tree.folder,
          ['merge', operation.commit],
          'worker',
          undefined,
          undefined,
          signal
        );
      return treeOid.test(operation.commit) && tree.branch.endsWith('/integrated')
        ? update([
            'merge',
            '--no-ff',
            '--no-edit',
            '--no-gpg-sign',
            '--no-verify',
            '--no-overwrite-ignore',
            '-m',
            'Combine worker changes',
            '--',
            operation.commit
          ])
        : null;
  }
}

const treeOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const checkoutArgs = [
  '--git-dir=.git',
  '--work-tree=.',
  '--literal-pathspecs',
  '--no-replace-objects'
];

// HEAD must still name the reviewed branch even when two branches share a commit.
// Check linked checkouts through their own registration, never the main checkout.
export function currentBranch(folder: string, common: string) {
  const marker = join(folder, '.git');
  const reg = marker === common ? common : markerTarget(marker);
  if (!reg || (reg !== common && !identifies(reg, marker, common))) return;
  const head = registrationValue(join(reg, 'HEAD'));
  if (treeOid.test(head)) return '';
  const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
  if (branch && !/[\p{Cc}\p{Cf}\ufffd]/u.test(branch)) return branch;
}

export async function readCheckout(
  chat: string,
  source: string,
  access: AccessChoice,
  saved?: Worktree
) {
  if (!access.liveReads || !access.liveWrites || access.privateMode || worktreeMissing()) return;
  const folder = saved?.folder ?? source;
  const common = commonDir(folder);
  if (
    !common ||
    (saved && (saved.source !== source || !linked(saved))) ||
    ![folder, source, dirname(common)].every((dir) => addable(dir, access).ok && directory(dir))
  )
    return;
  const branch = currentBranch(folder, common);
  if (branch === undefined || (saved && branch !== saved.branch)) return;
  const revision = () => inspectProjectGit(folder, common, ['rev-parse', '--verify', 'HEAD']);
  const sha = (await revision())?.trim();
  if (!sha || !treeOid.test(sha)) return;
  const edits =
    !saved &&
    access.aiReadsText &&
    !titlesOnlyAt(folder, access) &&
    !titlesOnlyAt(dirname(common), access);
  const status = edits
    ? await inspectProjectGit(folder, common, [
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
        '--no-renames',
        '-z'
      ])
    : null;
  if (
    (edits && (await revision())?.trim() !== sha) ||
    commonDir(folder) !== common ||
    currentBranch(folder, common) !== branch ||
    (saved && !linked(saved))
  )
    return;
  return reviewedFiles(
    { chat, source, folder, common, branch, sha, resume: !!saved },
    status,
    access
  );
}

export async function reviewCheckout(chat: string, source: string, resumeBranch?: string) {
  try {
    const mem = await memory();
    const access = await mem.getSetting<AccessChoice>('access');
    const saved =
      resumeBranch === undefined ? undefined : await mem.getSetting<Worktree>(treeKey(chat));
    if (!access || (resumeBranch !== undefined && (!saved || saved.branch !== resumeBranch)))
      return;
    return (await readCheckout(chat, source, access, saved ?? undefined))?.review;
  } catch {
    return;
  }
}

async function snapshotRepo(folder: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    access.privateMode ||
    !access.aiReadsText ||
    !directory(folder) ||
    !addable(folder, access).ok
  )
    return;
  const common = commonDir(folder);
  if (!common || !directory(join(common, 'objects')) || !addable(dirname(common), access).ok)
    return;
  const { check, titlesOnlyAt } = await import('./scope.ts');
  if (titlesOnlyAt(folder, access) || titlesOnlyAt(dirname(common), access)) return;
  const allowed = (file: string) => {
    if (!gitFileName(file)) return false;
    const path = join(folder, file);
    const result = check(path, access);
    if (!result.ok || result.path !== path || titlesOnlyAt(path, access)) return false;
    // A directory pathspec would let Git recursively include unchecked children.
    const info = lstatSync(path, { throwIfNoEntry: false });
    return !info || info.isFile();
  };
  return { tree: { source: folder, folder, common, branch: 'uuli/snapshot' }, allowed };
}

export function checkoutRegistration(folder: string, common: string) {
  const marker = join(folder, '.git');
  if (commonDir(folder) !== common) return null;
  return common === marker ? common : markerTarget(marker);
}

// Copy Git's stat cache so only dirty and untracked paths need live file checks.
// Unreferenced trees expire with Git GC. Never update a checkout's own index.
export async function snapshotWorktreeTree(folder: string, include?: (file: string) => boolean) {
  let scratch: string | undefined;
  try {
    const repo = await snapshotRepo(folder);
    if (!repo) return;
    const marker = join(folder, '.git');
    const gitDir = directory(marker) ? marker : markerTarget(marker);
    if (!gitDir || (gitDir !== repo.tree.common && !identifies(gitDir, marker, repo.tree.common)))
      return;
    const index = join(gitDir, 'index');
    const info = lstatSync(index, { throwIfNoEntry: false });
    // An empty first commit can have no index yet.
    if (!info ? !include && os !== 'win32' : !info.isFile() || realpathSync(index) !== index)
      return;
    scratch = await mkdtemp(
      join(
        process.platform === 'win32' ? realpathSync.native(tmpdir()) : realpathSync(tmpdir()),
        'uuli-tree-'
      )
    );
    if (info) await copyFile(index, join(scratch, 'index'));
    const options = [...checkoutArgs, '-c', 'core.splitIndex=false'];
    const snapshot = (...args: string[]) =>
      git(repo.tree, folder, [...options, ...args], 'snapshot', scratch);
    // Disable repository clean filters, including required and long-running drivers.
    const keys = await snapshot('config', '--name-only', '--list', '-z');
    if (keys === null) return;
    for (const key of new Set(keys.split('\0'))) {
      if (/^filter\..+\.(clean|process|required)$/.test(key))
        options.push('-c', key + (key.endsWith('.required') ? '=false' : '='));
    }
    const paths = await snapshot(
      'ls-files',
      '--modified',
      '--deleted',
      '--others',
      '--exclude-standard',
      '--deduplicate',
      '-z'
    );
    if (paths === null) return;
    const files = paths
      .split('\0')
      .filter((file) => (!include || include(file)) && repo.allowed(file));
    if (files.length) {
      const list = join(scratch, 'paths');
      await writeFile(list, files.join('\0') + '\0');
      if (
        (await snapshot('add', '-A', '--pathspec-from-file=' + list, '--pathspec-file-nul')) ===
        null
      )
        return;
    }
    const oid = (await snapshot('write-tree'))?.trim();
    return oid && treeOid.test(oid) ? oid : undefined;
  } catch {
    return;
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

export async function diffWorktreeTrees(
  folder: string,
  before: string,
  after: string,
  maxChars = 16000
) {
  if (!treeOid.test(before) || !treeOid.test(after)) return;
  try {
    const repo = await snapshotRepo(folder);
    if (!repo) return;
    const diff = (flags: string[], files: string[] = [], prefix?: number) =>
      git(
        repo.tree,
        folder,
        [
          ...checkoutArgs,
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--no-color',
          ...flags,
          before,
          after,
          '--',
          ...files
        ],
        'inspect',
        undefined,
        prefix
      );
    const names = await diff(['--name-only', '-z']);
    if (names === null) return;
    const paths = names.split('\0');
    const files = paths.filter(repo.allowed);
    // A file that replaced a directory would also select the old directory's private files.
    const selected = new Set(files);
    for (const path of paths) {
      for (
        let parent = posix.dirname(path);
        parent !== '.' && parent !== '/';
        parent = posix.dirname(parent)
      ) {
        if (selected.has(parent)) return;
      }
    }
    if (!files.length) return { files, patch: '', truncated: false };
    const limit = Math.max(0, Math.min(16000, Math.floor(maxChars) || 0));
    const patch = await diff(['--stat', '--patch'], files, limit + 1);
    if (patch === null) return;
    return { files, patch: patch.slice(0, limit), truncated: patch.length > limit };
  } catch {
    return;
  }
}

// Include untracked files and fail closed on incomplete listings. A workflow
// must never silently drop a path that needs separate review.
export async function integrationPaths(tree: Worktree) {
  if (!linked(tree) || !tree.initial || !treeOid.test(tree.initial)) throw Error();
  const inspect = (args: string[]) => git(tree, tree.folder, [...checkoutArgs, ...args], 'inspect');
  const tracked = await inspect([
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--name-only',
    '-z',
    tree.initial,
    '--'
  ]);
  const added = await inspect(['ls-files', '--others', '--exclude-standard', '-z', '--']);
  if (tracked === null || added === null || !linked(tree)) throw Error();
  const paths = [...new Set((tracked + added).split('\0').filter(Boolean))].sort();
  if (paths.length > 100 || paths.some((p) => !gitFileName(p))) throw Error();
  return paths;
}

// Inspect only the approved checkout. Never invoke a repository's diff driver.
export async function workflowChanges(tree: Worktree, path?: string, sinceCommit?: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !tree.initial ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree.initial) ||
    !access?.liveReads ||
    access.privateMode ||
    !linked(tree) ||
    !addable(tree.source, access).ok
  )
    return;
  const { check } = await import('./scope.ts');
  const allowed = (file: string) => {
    if (!gitFileName(file) || file.includes('..')) return false;
    const p = join(tree.folder, file);
    const result = check(p, access);
    return result.ok && result.path === p;
  };
  const inspect = (args: string[]) => git(tree, tree.folder, args, 'inspect');
  const diff = [
    '--literal-pathspecs',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames'
  ];
  const stats = await inspect([...diff, '--numstat', '-z', tree.initial, '--']);
  if (stats === null) return;
  const changedFiles = stats.split('\0').flatMap((line) => {
    const [plus, minus, ...parts] = line.split('\t');
    const file = parts.join('\t');
    return allowed(file)
      ? [
          {
            path: file,
            added: plus === '-' ? undefined : Number(plus),
            removed: minus === '-' ? undefined : Number(minus)
          }
        ]
      : [];
  });
  const untracked = await inspect(['ls-files', '--others', '--exclude-standard', '-z', '--']);
  for (const file of (untracked ?? '').split('\0'))
    if (allowed(file)) changedFiles.push({ path: file, added: undefined, removed: undefined });
  const log = await inspect([
    'log',
    '--no-show-signature',
    '--format=%H%x09%s',
    '-100',
    tree.initial + '..HEAD',
    '--'
  ]);
  const commits = (log ?? '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, ...subject] = line.split('\t');
      return { sha, subject: subject.join(' ') };
    });
  if (
    sinceCommit !== undefined &&
    (!treeOid.test(sinceCommit) || !commits.some((c) => c.sha === sinceCommit))
  )
    return;
  const patch =
    path && changedFiles.some((f) => f.path === path) && allowed(path)
      ? await inspect([...diff, sinceCommit ?? tree.initial, '--', path])
      : undefined;
  if (!linked(tree)) return;
  return { commits, changedFiles, patch };
}

export async function worktreeDirty(tree: Worktree) {
  if (!linkedCheckout(tree)) return;
  const status = await git(
    tree,
    tree.folder,
    ['status', '--porcelain=v1', '--untracked-files=normal'],
    'inspect'
  );
  if (status !== null && linkedCheckout(tree)) return status !== '';
}

export async function cleanPreview(tree: Worktree) {
  return linked(tree) && (await worktreeDirty(tree)) === false && linked(tree);
}

export async function previewHead(tree: Worktree) {
  if (!linked(tree)) return;
  const sha = (await git(tree, tree.folder, ['rev-parse', '--verify', 'HEAD'], 'inspect'))?.trim();
  return sha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) && linked(tree) ? sha : undefined;
}

// check-ignore without --no-index excludes tracked paths, including missing tracked files.
export async function unignoredPreviewFile(tree: Worktree, paths: string[]) {
  if (!paths.length) return;
  if (!linked(tree)) return paths[0];
  const result = await git(tree, tree.folder, ['check-ignore', '--', ...paths], 'inspect');
  const ignored = new Set(result?.trimEnd().split('\n'));
  return linked(tree) ? paths.find((path) => !ignored.has(path)) : paths[0];
}

// Read only local branch tips. Return the exact object the picker reviewed.
export async function branchChoices(source: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode || worktreeMissing())
    return [];
  const root = addable(source, access);
  if (!root.ok || root.kind !== 'code') return [];
  const common = commonDir(root.path);
  if (!common || !addable(dirname(common), access).ok) return [];
  const tree = { source: root.path, folder: root.path, common, branch: 'uuli/read' };
  const refs = await git(
    tree,
    root.path,
    [
      'for-each-ref',
      '--sort=-committerdate',
      '--count=500',
      '--format=%(refname) %(objectname)',
      'refs/heads',
      'refs/remotes/origin'
    ],
    'inspect'
  );
  return (refs ?? '')
    .trim()
    .split('\n')
    .flatMap((line) => {
      const [ref, sha] = line.split(' ');
      if (
        !validRef(ref) ||
        !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha) ||
        !/^refs\/(?:heads|remotes\/origin)\//.test(ref) ||
        ref.endsWith('/HEAD')
      )
        return [];
      return [{ ref, sha }];
    });
}

// Never follow a linked ancestor, nest a repository or replace an existing file.
function setupDirectory(root: string, name: string, missing = false) {
  const parts = name.split('/');
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if (missing && !lstatSync(path, { throwIfNoEntry: false })) continue;
    if (!directory(path) || lstatSync(join(path, '.git'), { throwIfNoEntry: false })) return;
  }
  return path;
}

// An approved copy is independent of the original. Require Git to ignore the file
// on both sides and never replace anything already in the checkout.
async function copySettings(chat: string, tree: Worktree, signal?: AbortSignal) {
  const { approvedCopies } = await import('../repo-config.ts');
  const plan = await approvedCopies(chat, tree.source);
  if (!plan) return true;
  if (tree.base === 'branch' && (!plan.baseBranch || tree.baseRef !== plan.baseBranch)) return true;
  const { files } = plan;
  if (files.some((name) => !gitFileName(name)) || (await unignoredPreviewFile(tree, files)))
    return false;
  const ignored = await git(tree, tree.source, ['check-ignore', '--', ...files], 'inspect');
  const matches = new Set(ignored?.trimEnd().split('\n'));
  if (files.some((name) => !matches.has(name))) return false;
  const { fileAt } = await import('./development.ts');
  if (
    !tree.initial ||
    (await previewHead(tree)) !== tree.initial ||
    (await approvedCopies(chat, tree.source))?.revision !== plan.revision ||
    !linked(tree) ||
    signal?.aborted
  )
    return false;
  const copies = files.map((name) => {
    const { path, info } = fileAt(tree.source, name);
    const parent = posix.dirname(name);
    const target = join(tree.folder, name);
    if (
      (parent !== '.' && !setupDirectory(tree.folder, parent)) ||
      lstatSync(target, { throwIfNoEntry: false })
    )
      throw Error();
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (
        !st.isFile() ||
        st.nlink !== 1 ||
        st.ino !== info.ino ||
        st.dev !== info.dev ||
        st.size !== info.size ||
        realpathSync(path) !== path
      )
        throw Error();
      const data = Buffer.alloc(st.size);
      if (readSync(fd, data, 0, data.length, 0) !== data.length) throw Error();
      return { name, target, data };
    } finally {
      closeSync(fd);
    }
  });
  for (const { name, target, data } of copies) {
    if (realpathSync(dirname(target)) !== dirname(target)) throw Error();
    const fd = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    );
    try {
      if (realpathSync(target) !== target || !linked(tree)) throw Error();
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    (tree.copied ??= []).push(name);
  }
  return true;
}

export async function prepareTree(
  chat: string,
  tree: Worktree,
  signal = new AbortController().signal,
  linksOnly = false
) {
  const setup = await checkoutSettings(chat, tree.source);
  if (!setup || !(setup.links.length || setup.cargoTarget || (!linksOnly && setup.command)))
    return true;
  if (signal.aborted) return false;
  const { macCommandEnv, macCommandsAvailable } = await import('./mac-command.ts');
  if (!macCommandsAvailable() || !linked(tree)) return false;
  const same = async () =>
    JSON.stringify(await checkoutSettings(chat, tree.source)) === JSON.stringify(setup) &&
    !!tree.initial &&
    (await previewHead(tree)) === tree.initial;
  if (await unignoredPreviewFile(tree, setup.links)) return false;
  if (setup.links.length) {
    const ignored = await git(tree, tree.source, ['check-ignore', '--', ...setup.links], 'inspect');
    const matches = new Set(ignored?.trimEnd().split('\n'));
    if (setup.links.some((path) => !matches.has(path))) return false;
  }
  if (setup.cargoTarget) {
    const ignored = await git(
      tree,
      tree.source,
      ['check-ignore', '--', setup.cargoTarget + '/'],
      'inspect'
    );
    if (!ignored || !setupDirectory(tree.source, setup.cargoTarget, true)) return false;
  }
  if (!(await same()) || signal.aborted) return false;
  const pairs = setup.links.map((name) => ({
    from: setupDirectory(tree.source, name),
    to: setupDirectory(tree.folder, name, true)
  }));
  for (const { from, to } of pairs) {
    if (!from || !to || lstatSync(to, { throwIfNoEntry: false })) return false;
  }
  for (const { from, to } of pairs) {
    if (!from || !to || !setupDirectory(tree.folder, relative(tree.folder, to), true)) return false;
    mkdirSync(dirname(to), { recursive: true });
    symlinkSync(from, to);
  }
  if (setup.cargoTarget) tree.cargoTarget = join(tree.source, setup.cargoTarget);
  const command = setup.command;
  if (!command || linksOnly) return true;
  const { openGate } = await import('../gate/index.ts');
  const { recorded } = await import('../ai/ledger.ts');
  const gate = await openGate('live:request_mac_command');
  if (!gate.fullText) return false;
  const result = await recorded(
    {
      gate,
      to: 'Mac command',
      profile: null,
      model: null,
      tools: false,
      bytes: Buffer.byteLength(command),
      pieces: 1
    },
    async () => {
      if (signal.aborted || !(await same())) return { ok: false, tokens: null };
      const env = { ...macCommandEnv(), ...nativeEnvironment };
      if (tree.cargoTarget) env.CARGO_TARGET_DIR = tree.cargoTarget;
      const run = await runGrouped('/bin/bash', ['--noprofile', '--norc', '-c', command], {
        cwd: tree.folder,
        env,
        ms: null,
        signal,
        keep: 1
      });
      return { ok: run.started && run.code === 0 && !run.timedOut, tokens: null };
    }
  );
  return !!(result.ledgerId && result.out.ok && (await same()));
}

// Never merge branches here. The selected base or one exact approved merge
// must contain every predecessor, including the user's current local base.
export async function waveBase(
  original: string,
  required: string[],
  contains: (tip: string, ancestor: string) => Promise<boolean>
) {
  if (!required.length) return original;
  if (required.some((s) => !/^[a-f0-9]{40}$/.test(s))) return;
  const tips = [...new Set([original, ...required])];
  for (const tip of tips) {
    let approved = true;
    for (const ancestor of tips) {
      if (tip === ancestor || (await contains(tip, ancestor))) continue;
      approved = false;
      break;
    }
    if (approved) return tip;
  }
}

async function create(
  chat: string,
  source: string,
  base: 'main' | 'local' | 'head' | 'branch',
  access: AccessChoice,
  selection?: string,
  required: string[] = [],
  reviewed?: ReturnType<typeof reviewedFiles>,
  branch?: string,
  worker?: WorkerBranch
) {
  const root = location();
  const common = commonDir(source);
  if (!common || !addable(dirname(common), access).ok)
    return failure('Choose a Git checkout whose main project Uuli can access.');
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
  if (!directory(root) || inside(source, root) || existsSync(join(root, '.git')))
    return failure(
      'Choose a project outside ~/Uuli Worktrees and check that folder is not a link or repository.'
    );
  const slug =
    basename(source)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, 48) +
    '-' +
    randomBytes(6).toString('hex');
  const tree: Worktree = {
    source,
    common,
    folder: join(root, checkoutName(slug)),
    branch: 'uuli/' + slug
  };
  if (branch) {
    if (!featureBranch.test(branch)) return failure('Choose a short feature name.');
    tree.branch = branch;
  }
  if (worker) {
    if (branch || !workerBranch.test(worker.branch) || !treeOid.test(worker.commit))
      return failure(changedReview);
    tree.branch = worker.branch;
  }
  const selected =
    base === 'branch'
      ? (await branchChoices(source)).find((b) => b.ref + '@' + b.sha === selection)
      : undefined;
  if (base === 'branch' && !selected)
    return failure('The branch changed. Choose its current commit again.');
  if (selected) tree.baseRef = selected.ref.replace(/^refs\/(heads|remotes)\//, '');
  const ref =
    worker?.commit ??
    (selected
      ? selected.ref
      : base === 'main'
        ? 'refs/remotes/origin/main'
        : base === 'local'
          ? 'refs/heads/main'
          : 'HEAD');
  const original = await git(tree, source, ['rev-parse', '--verify', '-q', ref + '^{commit}']);
  if (
    (worker && original !== worker.commit) ||
    (selected && original !== selected.sha) ||
    !original ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(original)
  )
    return failure(
      base === 'main'
        ? 'No local origin/main commit is available. Choose the current commit or fetch main first.'
        : 'Uuli needs a local Git commit to start an isolated worktree.'
    );
  const sha = await waveBase(
    original,
    required,
    async (tip, ancestor) =>
      (await git(tree, source, ['merge-base', '--is-ancestor', ancestor, tip], 'inspect')) !== null
  );
  if (
    reviewed &&
    (sha !== reviewed.review.sha || currentBranch(source, common) !== reviewed.review.branch)
  )
    return failure(changedReview);
  if (reviewed?.review.branch) tree.baseRef = reviewed.review.branch;
  if (selected?.ref.startsWith('refs/heads/') || (branch && reviewed?.review.branch))
    tree.parentBranch = tree.baseRef;
  if (!sha)
    return failure('Update the project base to include every earlier merge before resuming.');
  const step = recordStart({
    chat,
    kind: 'worktree',
    set: newId('c'),
    path: tree.folder,
    bytes: 0,
    before: null,
    after: null
  });
  let ok = false;
  let checkout: { branch: string; identity: NonNullable<Worktree['identity']> } | undefined;
  try {
    await markWorktreeRoot(root);
    const r = await git(tree, source, [
      'worktree',
      'add',
      '--quiet',
      '--no-track',
      '-b',
      tree.branch,
      '--',
      tree.folder,
      sha
    ]);
    ok =
      r !== null &&
      linked(tree) &&
      (await git(tree, tree.folder, ['rev-parse', '--verify', 'HEAD'])) === sha &&
      (await git(tree, tree.folder, ['status', '--porcelain=v1', '--untracked-files=all'])) === '';
    if (!ok)
      return failure(
        'Uuli couldn’t finish creating the worktree. No session started. Check ~/Uuli Worktrees before trying again.'
      );
    const identity = {
      folder: checkoutIdentity(tree.folder),
      common: checkoutIdentity(tree.common)
    };
    if (!identity.folder || !identity.common) return failure(missing);
    checkout = { branch: tree.branch, identity };
    return { ok: true as const, tree: { ...tree, identity, initial: sha, base } };
  } finally {
    recordDone(step.id, ok && !!checkout, { checkout });
  }
}

const starting = new Set<string>();
export function startingWork(chat: string) {
  return starting.has(chat);
}
const unsafe = 'Uuli couldn’t verify this worktree. You can still end the session and keep it.';
const inUse = 'Finish the running work before cleaning up this worktree.';
const registration = (tree: Worktree) =>
  join(tree.common, 'worktrees', registrationName(basename(tree.folder)));

// A stopped checkout is a cleanup target only. Never start a session or grant
// writes to inspect it. Use the latest saved record in preference to older ones.
export async function chatCheckouts(ids: string[], includeMissing = false) {
  const found = new Map<string, Checkout>();
  const wanted = new Set(ids);
  const add = (chat: string, tree: Worktree) => {
    if (!tree?.folder) return;
    const active = sessionOf(chat);
    const id =
      active?.worktree &&
      (active.worktree.folder === tree.folder ||
        active.worktree.companions?.some((c) => c.folder === tree.folder))
        ? active.id
        : null;
    found.set(JSON.stringify([chat, tree.folder]), {
      chat,
      folder: tree.folder,
      id,
      worktree: tree
    });
    for (const member of tree.companions ?? []) add(chat, member);
  };
  for (const s of recentTrees(wanted)) add(s.chat, s.worktree!);
  const keys = new Map(
    ids.flatMap(
      (id) =>
        [
          [treeKey(id), id],
          [previousTreesKey(id), id]
        ] as const
    )
  );
  const settings = await (
    await memory()
  ).db.query<{ key: string; value: Worktree | Worktree[] }>(
    'select key,value from settings where key=any($1::text[])',
    [Array.from(keys.keys())]
  );
  for (const { key, value } of settings.rows) {
    for (const tree of Array.isArray(value) ? value : [value]) add(keys.get(key)!, tree);
  }
  return [...found.values()].filter((s) => includeMissing || existsSync(s.folder));
}

// An ended checkout may outlive a deleted chat. Require Uuli's creation
// receipt, an intact registration, a clean index and a merged branch.
function receipt(chat: string, folder: string) {
  return steps().some((s) => s.chat === chat && s.kind === 'worktree' && s.path === folder && s.ok);
}

export type KeptTree = { chat: string; at: number; tree: Worktree };
export const keptKey = (folder: string) => 'kept-worktree:' + folder;

// Before retention records existed, recover only registered copies with a
// matching identity in this profile's creation journal.
export function historicalTree(folder: string): KeptTree | undefined {
  try {
    const step = steps().findLast((s) => s.kind === 'worktree' && s.ok && s.path === folder);
    if (!step?.checkout || !directory(folder)) return;
    const reg = markerTarget(join(folder, '.git'));
    if (!reg) return;
    const common = dirname(dirname(reg));
    const tree = { folder, common, source: dirname(common), ...step.checkout };
    if (basename(common) === '.git' && linked(tree)) return { tree, chat: step.chat, at: 0 };
  } catch {
    return;
  }
}

export async function mergedTrees(
  source: string,
  busy: (id: string) => boolean,
  tokens?: string[],
  trash = trashFiles
) {
  const result: { ready: { name: string; token: string }[]; moved: number } = {
    ready: [],
    moved: 0
  };
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode || worktreeMissing())
    return result;
  const project = addable(source, access);
  if (!project.ok || project.kind !== 'code') return result;
  const common = commonDir(project.path);
  if (!common || !addable(dirname(common), access).ok) return result;
  const candidates = new Map<string, Checkout>();
  const records = await mem.db.query<{ key: string }>(
    "select key from settings where key like 'chat-worktree:%' or key like 'chat-previous-worktrees:%'"
  );
  const ids = records.rows.map(({ key }) => key.slice(key.indexOf(':') + 1));
  for (const c of await chatCheckouts(ids))
    if (c.worktree?.source === project.path) candidates.set(c.folder, c);
  for (const s of steps()) {
    if (s.kind !== 'worktree' || !s.ok || candidates.has(s.path) || !existsSync(s.path)) continue;
    const slug = checkoutSlug(basename(s.path));
    if (!slug) continue;
    const tree = {
      source: project.path,
      common,
      folder: s.path,
      branch: s.checkout?.branch ?? 'uuli/' + slug,
      identity: s.checkout?.identity
    };
    if (linked(tree))
      candidates.set(s.path, { worktree: tree, id: null, chat: s.chat, folder: s.path });
  }
  for (const c of candidates.values()) {
    if (c.id || busy(c.chat) || starting.has(c.chat) || commandsRunning(c.folder)) continue;
    const tree = c.worktree!;
    const review = await reviewRemoval(c);
    if ('reason' in review || review.dirty || (tokens && !tokens.includes(review.token))) continue;
    const base = await preferredBase(project.path, access);
    const ref =
      base === 'main' ? 'refs/remotes/origin/main' : base === 'local' ? 'refs/heads/main' : 'HEAD';
    const head = await previewHead(tree);
    if (
      !head ||
      (await git(tree, project.path, ['merge-base', '--is-ancestor', head, ref], 'inspect')) ===
        null
    )
      continue;
    if (!tokens) result.ready.push({ name: basename(c.folder), token: review.token });
    else if ((await removeWorktree(c, 'trash', review.token, () => busy(c.chat), trash)).ok) {
      result.moved++;
      const { logApproval } = await import('../approval-history.ts');
      await logApproval(c.chat, 'trash-worktree', 'allowed', 'once');
    }
  }
  return result;
}

// Keep individual links for Settings and group only the selected chats for cleanup.
async function cleanupGroups(ids: string[]) {
  const groups = new Map<string, Checkout[]>();
  for (const c of await chatCheckouts(ids)) {
    const group = groups.get(c.folder) ?? [];
    group.push(c);
    groups.set(c.folder, group);
  }
  return [...groups.values()].map((group) => group.sort((a, b) => a.chat.localeCompare(b.chat)));
}

function selected(group: Checkout[]) {
  return new Set(group.map((c) => c.chat));
}

export async function reviewChatTrees(ids: string[], busy: (chat: string) => boolean) {
  const groups = await cleanupGroups(ids);
  const folders = new Set(groups.map(([target]) => target.folder));

  // Git runs from the source, which may be inside another selected checkout.
  function parentName(target: Checkout) {
    let path = target.worktree?.source;
    while (path && path !== dirname(path)) {
      if (path !== target.folder && folders.has(path)) return basename(path);
      path = dirname(path);
    }
  }

  async function reviewGroup(group: Checkout[]) {
    const target = group[0];
    const review = group.some((c) => busy(c.chat) || starting.has(c.chat))
      ? { reason: 'Waiting for running work in this chat to finish. Checking again…', retry: true }
      : commandsRunning(target.folder)
        ? {
            reason: 'A command or preview may still be using these files. Checking again…',
            retry: true
          }
        : await reviewRemoval(target, group);
    const parent = parentName(target);
    return {
      chat: target.chat,
      chats: [...selected(group)],
      name: basename(target.folder),
      ...(parent ? { parent } : {}),
      active: checkoutLocks(target.folder, selected(group)).length > 0,
      ...review,
      ...('reason' in review && review.reason === shared
        ? { sharing: sharingSession(target, selected(group))?.chat }
        : {})
    };
  }

  // The phone binds its review revision to the original group order.
  const rows: Awaited<ReturnType<typeof reviewGroup>>[] = [];
  let next = 0;
  async function worker() {
    while (next < groups.length) {
      const index = next++;
      rows[index] = await reviewGroup(groups[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, groups.length) }, worker));
  return rows;
}

export async function cleanChatTree(
  chats: string[] | string,
  name: string,
  mode: 'trash' | 'permanent',
  token: string,
  busy: (chat: string) => boolean,
  trash = trashFiles
) {
  const ids = typeof chats === 'string' ? [chats] : chats;
  const group = (await cleanupGroups(ids)).find((g) => basename(g[0].folder) === name);
  if (!group || group.length !== ids.length) return failure(unsafe);
  const target = group[0];
  const sessions = checkoutLocks(target.folder, selected(group));
  const result = await removeWorktree(target, mode, token, () => ids.some(busy), trash, group);
  return { ...result, sessions };
}

const shared =
  'Still active in another open chat. End its work session or include that chat in cleanup.';
const workflow = 'Finish or stop the running workflow before cleaning up this worktree.';

function orphaned(tree: Worktree) {
  // ENOENT only. An inaccessible repository or a changed Git link is not an orphan.
  if (
    !readHome() ||
    dirname(tree.folder) !== location() ||
    !directory(tree.folder) ||
    lstatSync(tree.source, { throwIfNoEntry: false }) ||
    lstatSync(tree.common, { throwIfNoEntry: false })
  )
    return false;
  const marker = join(tree.folder, '.git');
  return markerTarget(marker) === registration(tree);
}

function blocked(session: Checkout, tree: Worktree, chats: ReadonlySet<string>, orphan: boolean) {
  const slug = checkoutSlug(basename(tree.folder));
  if (
    !readHome() ||
    dirname(tree.folder) !== location() ||
    !directory(tree.folder) ||
    session.folder !== tree.folder ||
    tree.source === tree.folder ||
    !slug ||
    (tree.branch !== 'uuli/' + slug &&
      !(tree.identity && (featureBranch.test(tree.branch) || workerBranch.test(tree.branch))))
  )
    return unsafe;
  if (sharedCheckout(session, chats)) return shared;
  if (orphan) return orphaned(tree) ? undefined : unsafe;
  const checkout = linkedCheckout(tree);
  if (!checkout) return unsafe;
  const reg = registration(tree);
  if (lstatSync(join(reg, 'locked'), { throwIfNoEntry: false }))
    return 'Check why Git locked this worktree. When it’s safe, unlock it in Git and review again.';
  if (lstatSync(join(reg, 'modules'), { throwIfNoEntry: false }))
    return 'This worktree has Git submodules. Check them before removing it manually.';
  for (const name of ['index.lock', 'HEAD.lock']) {
    if (lstatSync(join(reg, name), { throwIfNoEntry: false }))
      return `A Git operation holds ${name}. Wait for Git to finish and review again, or keep the files.`;
  }
  if (
    [
      'MERGE_HEAD',
      // REBASE_HEAD can outlive a rebase. Both backends keep state while active.
      'rebase-merge',
      'rebase-apply',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'sequencer',
      'BISECT_START'
    ].some((name) => lstatSync(join(reg, name), { throwIfNoEntry: false }))
  )
    return 'A Git operation is in progress. Finish the merge, rebase or other operation first.';
  if (checkout.branch !== tree.branch)
    return 'Switch back to the original worktree branch before cleanup.';
  if (session.id !== null && sessionOf(session.chat)?.id !== session.id) return inUse;
}

// With no Git index, treat everything as unsaved. Fingerprint metadata only, including
// nested edits. Do not follow shared build links or descend into another volume.
async function orphanSnapshot(folder: string) {
  const hash = createHash('sha256');
  const root = await lstat(folder, { bigint: true });
  async function visit(path: string) {
    const s = await lstat(path, { bigint: true });
    if (s.dev !== root.dev) throw Error();
    hash.update(JSON.stringify([path, String(s.ino), String(s.ctimeNs), String(s.mtimeNs)]));
    if (!s.isDirectory()) return;
    if (!directory(path)) throw Error();
    for (const name of (await readdir(path)).sort()) await visit(join(path, name));
  }
  await visit(folder);
  return hash.digest('hex');
}

export async function workflowUsesCheckout(
  chat: string,
  tree: Pick<Worktree, 'folder' | 'common'>
) {
  const mem = await memory();
  const activeRun = await mem.db.query(
    `select 1 from workflow_tasks t join workflow_runs r on r.id=t.run_id
        left join settings s on s.key='chat-worktree:'||t.child_chat_id
        where (t.child_chat_id=$1 or t.workspace->>'checkout'=$2 or (s.value->>'folder'=$2 and s.value->>'common'=$3))
          and r.status not in ('completed','cancelled','failed') limit 1`,
    [chat, tree.folder, tree.common]
  );
  return activeRun.rows.length > 0;
}

export async function reviewRemoval(
  session: Checkout,
  group: Checkout[] = [session]
): Promise<Removal> {
  const tree = session.worktree;
  try {
    if (!tree) return { reason: unsafe };
    const chats = selected(group);
    const orphan = orphaned(tree);
    const reason = blocked(session, tree, chats, orphan);
    if (reason) return { reason };
    const locks = checkoutLocks(tree.folder, chats);
    const mem = await memory();
    if (await workflowUsesCheckout(session.chat, tree)) return { reason: workflow };
    // A finished team can leave several closed chats on the same integration
    // branch. A cleanup from just one chat must not remove its peers’ copy.
    if (workerBranch.test(tree.branch)) {
      const registrations = await mem.db.query<{ key: string }>(
        "select key from settings where key like 'chat-worktree:%' and value->>'folder'=$1 and value->>'common'=$2",
        [tree.folder, tree.common]
      );
      const keys = new Set([...chats].map(treeKey));
      if (registrations.rows.some((r) => !keys.has(r.key)))
        return { reason: 'Include every chat using this team copy in cleanup.' };
    }
    const access = await mem.getSetting<AccessChoice>('access');
    if (!access?.liveReads || !access.liveWrites || access.privateMode || worktreeMissing())
      return {
        reason: 'Enable file access and changes outside private mode to clean up worktrees.'
      };
    if (!orphan && !addable(tree.source, access).ok)
      return { reason: 'Restore access to the original project before cleanup.' };
    const same = (saved?: Worktree | null) =>
      saved?.source === tree.source &&
      saved.folder === tree.folder &&
      saved.branch === tree.branch &&
      saved.common === tree.common;
    for (const c of group) {
      if (!same(c.worktree)) return { reason: unsafe };
      const current = await mem.getSetting<Worktree>(treeKey(c.chat));
      if (same(current)) continue;
      if (c.id !== null || current?.folder === tree.folder) return { reason: unsafe };
      const previous = await mem.getSetting<Worktree[]>(previousTreesKey(c.chat));
      if (!previous?.some(same) && !receipt(c.chat, tree.folder)) {
        const kept = await mem.getSetting<KeptTree>(keptKey(tree.folder));
        if (kept?.chat !== c.chat || !same(kept.tree) || !kept.tree.identity || !linked(kept.tree))
          return { reason: unsafe };
      }
    }
    function reviewed(snapshot: unknown, dirty: boolean, counts?: ChangeCounts): Removal {
      const token = createHash('sha256')
        .update(JSON.stringify([[...chats], locks, tree, orphan, snapshot]))
        .digest('hex');
      const deleteToken = createHash('sha256')
        .update('delete:' + token)
        .digest('hex');
      return { token, deleteToken, dirty, counts, ...(orphan ? { orphan: true } : {}) };
    }
    if (orphan) return reviewed(await orphanSnapshot(tree.folder), true);
    const inspect = (args: string[]) => git(tree, tree.folder, args, 'inspect');
    const [head, status] = await Promise.all([
      inspect(['rev-parse', '--verify', 'HEAD']),
      inspect([
        'status',
        '--porcelain=v1',
        '--no-renames',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=none'
      ])
    ]);
    if (
      !head ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head.trim()) ||
      status === null ||
      blocked(session, tree, chats, false)
    )
      return { reason: unsafe };
    const entries = status.split('\0').filter(Boolean);
    // The Git index may hold a staged version that no longer exists in the folder.
    const counts = changeCounts(entries);
    if (counts.staged)
      return {
        counts,
        reason:
          'Git has staged changes. Keep the files, or save the staged versions in a commit and review again.'
      };
    const dirty = entries.some((e) => e[0] !== '!');
    const identity = (path: string) => {
      const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      return s ? `${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}` : null;
    };
    // Status alone doesn't change when someone edits an already modified file.
    const changed = entries.map((e) => {
      const file = e.slice(3).replace(/\/$/, '');
      if (!gitFileName(file)) throw Error();
      const path = join(tree.folder, file);
      if (!inside(tree.folder, path) || !directory(dirname(path))) return null;
      return identity(path);
    });
    return reviewed(
      [
        head,
        status,
        changed,
        identity(tree.folder),
        identity(registration(tree)),
        identity(join(tree.folder, '.git'))
      ],
      dirty,
      counts
    );
  } catch {
    return { reason: unsafe };
  }
}

const removals = new Map<string, Promise<void>>();

export async function removeWorktree(
  session: Checkout,
  mode: 'trash' | 'permanent',
  token: unknown,
  answering: () => boolean,
  trash = trashFiles,
  group: Checkout[] = [session],
  stillEligible?: () => Promise<boolean>
) {
  const chats = selected(group);
  const tree = session.worktree;
  if (
    !tree ||
    (mode !== 'trash' && mode !== 'permanent') ||
    typeof token !== 'string' ||
    group.some((c) => starting.has(c.chat))
  )
    return failure(unsafe);
  const permanent = mode === 'permanent';
  for (const chat of chats) starting.add(chat);
  let outcome: 'trashed' | 'deleted' | 'cleanupFailed' = 'cleanupFailed';
  let release: (() => void) | null = null;
  // Git scans sibling registrations during removal. Wait before reviewing so
  // each cleanup sees the previous one finished, including Trash unregister.
  const previous = removals.get(tree.common);
  const turn = Promise.withResolvers<void>();
  removals.set(tree.common, turn.promise);
  try {
    await previous;
    const locks = checkoutLocks(tree.folder, chats);
    const check = await reviewRemoval(session, group);
    if ('reason' in check) return failure(check.reason);
    if ((permanent ? check.deleteToken : check.token) !== token)
      return failure('The worktree changed. Review it again before cleanup.');
    if (await workflowUsesCheckout(session.chat, tree)) return failure(workflow);
    if (
      stillEligible &&
      (permanent || check.dirty || check.orphan || locks.length || !(await stillEligible()))
    )
      return failure(inUse);
    // Workflow and eligibility checks can yield long enough for another app to
    // stage a version absent from disk. Recheck before reserving or ending chats.
    const latest = await reviewRemoval(session, group);
    if ('reason' in latest) return failure(latest.reason);
    if ((permanent ? latest.deleteToken : latest.token) !== token)
      return failure('The worktree changed. Review it again before cleanup.');
    const reason = blocked(session, tree, chats, !!check.orphan);
    if (reason) return failure(reason);
    if (
      answering() ||
      commandsRunning(session.folder) ||
      JSON.stringify(locks) !== JSON.stringify(checkoutLocks(tree.folder, chats))
    )
      return failure(inUse);
    release = reserveCheckout(session, chats);
    if (!release) return failure(inUse);
    const step = recordStart({
      chat: session.chat,
      kind: permanent ? 'worktreeDelete' : 'worktreeTrash',
      set: newId('c'),
      path: tree.folder,
      bytes: 0,
      before: null,
      after: null
    });
    let removed = false;
    try {
      const active = new Set(locks.map((s) => s.chat));
      // Revoke shared grants in a single journal write. A historical checkout
      // must never end a newer session in another folder.
      if (chats.size > 1) stopSessions(active);
      if (permanent && check.orphan) {
        if (!orphaned(tree)) return failure(unsafe);
        await rm(tree.folder, { recursive: true });
        removed = !lstatSync(tree.folder, { throwIfNoEntry: false });
        if (!removed) return failure(unsafe);
      } else if (permanent) {
        // Only Git can remove the verified checkout and its own registration. One
        // --force permits reviewed edits, never a locked checkout. Keep all refs.
        const result = await git(
          tree,
          tree.source,
          ['worktree', 'remove', ...(check.dirty ? ['--force'] : []), '--', tree.folder],
          'remove'
        );
        removed =
          result !== null &&
          !lstatSync(tree.folder, { throwIfNoEntry: false }) &&
          !lstatSync(registration(tree), { throwIfNoEntry: false });
        if (!removed)
          return failure(
            'Git couldn’t finish deleting the worktree. Check the folder for remaining files.'
          );
      } else {
        const result = await trash([tree.folder]);
        removed =
          !isUnavailable(result) &&
          !!result[0] &&
          !lstatSync(tree.folder, { throwIfNoEntry: false });
        if (!removed)
          return failure(
            os === 'win32'
              ? 'Uuli couldn’t move the worktree to the Recycle Bin. Check the folder and its permissions.'
              : os === 'linux'
                ? 'Uuli couldn’t move the worktree to Trash. Check the folder and its permissions.'
                : 'Finder couldn’t move the worktree to Trash. Check the folder and Finder permissions.'
          );
      }
    } finally {
      recordDone(step.id, removed);
    }
    if (chats.size === 1 && locks.length) stopSessions(chats);
    const mem = await memory();
    await mem.db.transaction(async (tx) => {
      await tx.query('delete from settings where key=$1', [keptKey(tree.folder)]);
      await tx.query("delete from settings where key=any($1::text[]) and value->>'folder'=$2", [
        [...chats].map(treeKey),
        tree.folder
      ]);
      for (const chat of chats) {
        const key = previousTreesKey(chat);
        const { rows } = await tx.query<{ value: Worktree[] }>(
          'select value from settings where key=$1 for update',
          [key]
        );
        const previous = rows[0]?.value;
        if (previous?.some((t) => t.folder === tree.folder))
          await tx.query('update settings set value=$2 where key=$1', [
            key,
            JSON.stringify(previous.filter((t) => t.folder !== tree.folder))
          ]);
      }
    });
    if (permanent || check.orphan) {
      outcome = permanent ? 'deleted' : 'trashed';
      return { ok: true as const };
    }
    const cleared = await git(
      tree,
      tree.source,
      ['worktree', 'remove', '--', tree.folder],
      'unregister'
    );
    if (cleared === null)
      return {
        ok: true as const,
        warning:
          os === 'win32'
            ? 'The worktree is in the Recycle Bin, but Git still lists it. The branch is safe.'
            : 'The worktree is in Trash, but Git still lists it. The branch is safe.'
      };
    outcome = 'trashed';
    return { ok: true as const };
  } catch {
    return failure('Uuli couldn’t finish cleanup. Check the worktree folder and Git status.');
  } finally {
    turn.resolve();
    if (removals.get(tree.common) === turn.promise) removals.delete(tree.common);
    release?.();
    for (const chat of chats) starting.delete(chat);
    record('chat.worktree', { outcome });
  }
}

const changedReview = 'The checkout or its edits changed. Refresh the review and choose again.';
const workerBranch = /^uuli\/[a-z0-9_-]{1,32}\/(?:[a-z0-9_-]{1,32})$/;
type WorkerBranch = { branch: string; commit: string };
export const featureBranch = /^feat\/[a-z0-9][a-z0-9-]{0,62}$/;
export type FeaturePlan = {
  branch: string;
  companions: { path: string; selection: string }[];
  move: boolean;
  current: () => Promise<boolean>;
};
export async function beginWork(
  chat: string,
  path: string,
  mode: StartMode,
  expectedBranch?: string,
  setup: boolean | 'links' = true,
  signal?: AbortSignal,
  required: string[] = [],
  selection?: CheckoutSelection,
  feature?: FeaturePlan,
  worker?: WorkerBranch
) {
  if (starting.has(chat) || sessionOf(chat))
    return failure('A session is already starting or active in this chat.');
  starting.add(chat);
  const isolated = mode !== 'current';
  let outcome: 'created' | 'resumed' | 'failed' = 'failed';
  try {
    const mem = await memory();
    if (switching.has(chat) || (await mem.getSetting(selectionKey(chat))))
      return failure('Switch to this computer before starting local work.');
    const access = await mem.getSetting<AccessChoice>('access');
    if (!access?.liveReads || !access.liveWrites || access.privateMode)
      return failure('Enable file access before starting work.');
    if (
      selection !== undefined &&
      (!isSelection(selection) ||
        (mode !== 'head' && mode !== 'resume') ||
        purposeOf(chat, path) === 'checkout-pr' ||
        (mode === 'resume' && (!expectedBranch || selection.files.length)))
    )
      return failure(changedReview);
    const connectors = (await mem.getSetting<boolean>(connectorKey(chat))) !== false;
    if (!isolated) return startSession(chat, path, access, Date.now(), undefined, connectors);
    const a = addable(path, access);
    if (!a.ok || a.kind !== 'code' || !readHome() || worktreeMissing())
      return failure(`Choose an available Git project on this ${machine}.`);
    let tree: Worktree;
    if (mode === 'resume') {
      const saved = await mem.getSetting<Worktree>(treeKey(chat));
      if (
        !saved ||
        (expectedBranch !== undefined && saved.branch !== expectedBranch) ||
        saved.source !== a.path ||
        !linked(saved)
      )
        return failure(missing);
      if (
        selection &&
        (await readCheckout(chat, a.path, access, saved))?.review.token !== selection.token
      )
        return failure(changedReview);
      tree = saved;
    } else {
      const reviewed = selection ? await readCheckout(chat, a.path, access) : undefined;
      if (
        selection &&
        (!reviewed ||
          reviewed.review.token !== selection.token ||
          selection.files.some((file) => !reviewed.data.has(file)))
      )
        return failure(changedReview);
      if (feature && (!(await feature.current()) || (feature.move && !selection?.files.length)))
        return failure(changedReview);
      const made = await create(
        chat,
        a.path,
        mode,
        access,
        expectedBranch,
        required,
        reviewed,
        feature?.branch,
        worker
      );
      if (!made.ok) return made;
      tree = made.tree;
      if (feature) {
        // Register each successful checkout, even if another repo goes away.
        // Never delete a newly created branch or folder on a partial failure.
        const previous = (await chatCheckouts([chat], true)).map((s) => s.worktree);
        const keep = () => mem.setSetting(previousTreesKey(chat), [...previous, tree]);
        await keep();
        for (const member of feature.companions) {
          if (signal?.aborted || !(await feature.current()))
            return failure(changedReview + ' The new copies were kept.');
          const extra = await create(
            chat,
            member.path,
            'branch',
            access,
            member.selection,
            [],
            undefined,
            feature.branch
          );
          if (!extra.ok)
            return failure(extra.message + ' Earlier copies were kept in Uuli Worktrees.');
          (tree.companions ??= []).push(extra.tree);
          await keep();
        }
        if (!(await feature.current()) || tree.companions?.some((c) => !linked(c)))
          return failure(changedReview + ' The new copies were kept.');
      }
      if (selection?.files.length) {
        // Never run a saved setup command against imported code, or pull along
        // a folder's ignored settings. This new copy starts with local edits.
        setup = false;
        const [verified, fresh, at] = await Promise.all([
          readCheckout(chat, a.path, access),
          cleanPreview(tree),
          previewHead(tree)
        ]);
        const current = await mem.getSetting<AccessChoice>('access');
        if (
          !current?.liveReads ||
          !current.liveWrites ||
          !current.aiReadsText ||
          current.privateMode ||
          titlesOnlyAt(dirname(tree.common), current) ||
          !fresh ||
          at !== tree.initial ||
          !verified ||
          verified.review.token !== selection.token ||
          (feature && !(await feature.current())) ||
          signal?.aborted ||
          !linked(tree) ||
          tree.initial !== verified.review.sha
        )
          return failure(changedReview + ' The unused copy is in ~/Uuli Worktrees.');
        try {
          if (feature?.move)
            moveEdits(chat, a.path, tree.folder, verified, selection.files, current);
          else bringEdits(a.path, tree.folder, verified, selection.files, current);
        } catch {
          if (feature?.move)
            return failure(
              'The move stopped. Check the new worktree and original folder, including any .uuli-move- backup, before editing.'
            );
          return failure(
            'Uuli couldn’t bring every edit along. The unfinished copy is in ~/Uuli Worktrees. Your original is unchanged.'
          );
        }
      }
      // A previous checkout can be on a temporarily unmounted drive. Keep
      // its registration so it is still listed when the drive returns.
      const previous = await chatCheckouts([chat], true);
      if (previous.length)
        await mem.setSetting(
          previousTreesKey(chat),
          previous
            .filter(
              (s) =>
                s.folder !== tree.folder && !tree.companions?.some((t) => t.folder === s.folder)
            )
            .map((s) => s.worktree)
        );
      await mem.setSetting(treeKey(chat), tree);
      if (
        setup &&
        purposeOf(chat, path) !== 'checkout-pr' &&
        !(await copySettings(chat, tree, signal).catch(() => false))
      )
        return failure(
          'Check that the selected files exist and are ignored in both checkouts. The new worktree was kept.'
        );
      if (
        setup &&
        purposeOf(chat, path) !== 'checkout-pr' &&
        !(await prepareTree(chat, tree, signal, setup === 'links').catch(() => false))
      )
        return failure(
          'Worktree setup failed. The new checkout was kept. Check ignored folders, access and the setup command before trying again.'
        );
      if (tree.cargoTarget || tree.copied) await mem.setSetting(treeKey(chat), tree);
    }
    const now = await mem.getSetting<AccessChoice>('access');
    if (
      signal?.aborted ||
      !now?.liveReads ||
      !now.liveWrites ||
      now.privateMode ||
      !addable(a.path, now).ok ||
      !linked(tree) ||
      sessionOf(chat)
    )
      return failure(missing);
    const result = startSession(chat, tree.folder, now, Date.now(), tree, connectors);
    if (result.ok) outcome = mode === 'resume' ? 'resumed' : 'created';
    return result;
  } catch {
    return failure(
      'Uuli couldn’t open this checkout. Check the project folder and Git installation.'
    );
  } finally {
    starting.delete(chat);
    if (isolated) record('chat.worktree', { outcome });
  }
}

const switchMessages = {
  checkout_unverified: missing,
  team_active: 'Wait for the active team run to finish before switching worktrees.',
  preview_active: 'Stop the running preview before switching worktrees.',
  busy: 'Wait for commands and other work in this checkout to finish.',
  unsaved_changes: 'Review your uncommitted changes before switching worktrees.',
  watch_active: 'Review the pending pull request before switching worktrees.',
  access: 'Check file access and switch to this computer before starting work.',
  session_changed: 'The work session changed. Review the current checkout again.'
};

export async function switchBlocker(
  chat: string,
  tree: Worktree,
  id: string | null,
  requireClean = false,
  locked = false
) {
  const { workers } = await import('../workflows/active.ts');
  const { previewActive } = await import('./dev-server.ts');
  if (workers.has(chat) || (await workflowUsesCheckout(chat, tree))) return 'team_active';
  const { db } = await memory();
  const run = await db.query(
    "select 1 from workflow_runs where parent_chat_id=$1 and status not in ('completed','cancelled','failed') limit 1",
    [chat]
  );
  if (run.rows.length) return 'team_active';
  const dirty = await worktreeDirty(tree);
  if (dirty === undefined) return 'checkout_unverified';
  if (previewActive(chat)) return 'preview_active';
  if (commandsRunning(tree.folder) || (!locked && starting.has(chat))) return 'busy';
  if (requireClean && dirty) return 'unsaved_changes';
  const current = sessionOf(chat);
  if ((current?.id ?? null) !== id || (current && current.worktree?.branch !== tree.branch))
    return 'session_changed';
  return null;
}

type SwitchTrigger = 'auto' | 'checkout-pr' | 'tool' | 'ui';
export function blockedSwitch(trigger: SwitchTrigger, reason: keyof typeof switchMessages) {
  record('chat.worktreeSwitch', { trigger, outcome: 'blocked', reason });
  return { ...failure(switchMessages[reason]), reason };
}

export async function switchWorktree(opts: {
  chat: string;
  previous: Worktree;
  expectedSessionId: string | null;
  trigger: SwitchTrigger;
  mode?: Exclude<StartMode, 'current' | 'resume'>;
  expectedBranch?: string;
  setup: boolean;
  signal: AbortSignal;
  requireClean?: boolean;
  valid?: () => boolean | Promise<boolean>;
  prepareNewTree?: (tree: Worktree) => Promise<boolean>;
}) {
  const { chat, previous, expectedSessionId: id, trigger, signal } = opts;
  const blocked = (reason: keyof typeof switchMessages) => blockedSwitch(trigger, reason);
  if (starting.has(chat)) return blocked('busy');
  starting.add(chat);
  let recorded = false;
  const refuse = (reason: keyof typeof switchMessages) => {
    recorded = true;
    return blocked(reason);
  };
  try {
    const mem = await memory();
    const { load, clearSettledWatch, withWatchLock } = await import('./pull-watch.ts');
    const { retireThread } = await import('../ai/continuity.ts');
    const { finishWorkRequest, workRequest } = await import('./work-wait.ts');
    const { installsOn } = await import('./installs.ts');
    const { forgetSession } = await import('./preview-access.ts');
    const clean = trigger === 'auto' || opts.requireClean === true;
    const check = async () => {
      const reason = await switchBlocker(chat, previous, id, clean, true);
      if (reason) return refuse(reason);
      if (clean) {
        const job = await load(chat);
        if (job && !settledPull(job.state)) return refuse('watch_active');
      }
      const access = await mem.getSetting<AccessChoice>('access');
      if (
        !access?.liveReads ||
        !access.liveWrites ||
        access.privateMode ||
        !addable(previous.source, access).ok ||
        (await mem.getSetting(selectionKey(chat))) ||
        switching.has(chat)
      )
        return refuse('access');
      const saved = await mem.getSetting<Worktree>(treeKey(chat));
      if (!id && (trigger !== 'auto' || saved?.folder !== previous.folder || !linked(previous)))
        return refuse('session_changed');
      const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
      if (opts.valid && !(await opts.valid())) return refuse('session_changed');
      const current = sessionOf(chat);
      if (
        signal.aborted ||
        (current?.id ?? null) !== id ||
        (current &&
          (current.folder !== previous.folder || current.worktree?.branch !== previous.branch))
      )
        return refuse('session_changed');
      return { ok: true as const, access, choice, current, saved };
    };
    const first = await check();
    if (!first.ok) return first;
    const mode = opts.mode ?? (await preferredBase(previous.source, first.access));
    const made = await create(chat, previous.source, mode, first.access, opts.expectedBranch);
    if (!made.ok) return made;
    const { tree } = made;
    const history = (await chatCheckouts([chat], true)).map((c) => c.worktree!);
    // Keep the original registration even if native tools changed its branch.
    if (!history.some((t) => t.folder === previous.folder)) history.push(previous);
    await mem.setSetting(previousTreesKey(chat), [...history, tree]);
    if (signal.aborted || (sessionOf(chat)?.id ?? null) !== id) return refuse('session_changed');
    if (opts.prepareNewTree && !(await opts.prepareNewTree(tree)))
      return refuse('checkout_unverified');
    if (
      trigger !== 'checkout-pr' &&
      opts.setup &&
      (!id || forMode(sessionOf(chat), first.choice?.mode, first.choice?.profile)?.commandsFine) &&
      (!(await copySettings(chat, tree, signal)) || !(await prepareTree(chat, tree, signal)))
    )
      return failure('Worktree setup failed. The new checkout was kept for inspection.');
    const result = await withWatchLock(chat, async () => {
      const now = await check();
      if (!now.ok) return now;
      const { access, choice, current, saved } = now;
      const connectors = current
        ? current.connectors !== false
        : (await mem.getSetting<boolean>(connectorKey(chat))) !== false;
      if (!linked(tree)) return refuse('checkout_unverified');
      await mem.setSetting(treeKey(chat), tree);
      const restore = async () => {
        await mem.setSetting(treeKey(chat), saved);
      };
      if (
        signal.aborted ||
        switching.has(chat) ||
        commandsRunning(previous.folder) ||
        (sessionOf(chat)?.id ?? null) !== id
      ) {
        await restore();
        return refuse('session_changed');
      }
      const started = startSession(chat, tree.folder, access, Date.now(), tree, connectors);
      if (!started.ok) {
        await restore();
        return started;
      }
      const next = started.session;
      const old: Session | null = forMode(current, choice?.mode, choice?.profile);
      if (choice?.mode === 'auto' && (!id || old?.preset?.mode === 'auto')) {
        setPreset(
          chat,
          next.id,
          choice.profile,
          'auto',
          installsOn(access) && (!id || !!old?.fetchesFine),
          !id || old?.fileSaving === 'auto',
          !id || !!old?.commandsFine
        );
      } else if (current) {
        if (current.commandsFine) setCommandsFine(chat, next.id, true);
        if (current.fetchesFine && installsOn(access)) setFetchesFine(chat, true);
        if (current.fileSaving === 'auto') setSessionSaving(chat, next.id, 'auto');
      }
      if (id) {
        forgetSession(id);
        finishWorkRequest(chat, workRequest(chat, 'commands', id), null);
      }
      retireThread(chat);
      record('chat.worktreeSwitch', { trigger, outcome: 'switched' });
      recorded = true;
      return { ok: true as const, session: sessionOf(chat) ?? next, previous, access };
    });
    if (result.ok) {
      await mem.setSetting(previousTreesKey(chat), history).catch(() => {});
      await clearSettledWatch(chat, previous.branch).catch(() => {});
    }
    return result;
  } catch {
    return failure('Uuli couldn’t finish switching worktrees. Check the project and Git status.');
  } finally {
    starting.delete(chat);
    if (!recorded) record('chat.worktreeSwitch', { trigger, outcome: 'failed' });
  }
}

// Never repurpose a checkout with local work, even ignored output or a clean local commit.
export async function pristine(tree: Worktree) {
  return (
    !!tree.initial &&
    /^uuli\/[\w.-]+$/.test(tree.branch) &&
    linked(tree) &&
    (await git(tree, tree.folder, ['rev-parse', '--verify', 'HEAD'])) === tree.initial &&
    (await git(
      tree,
      tree.folder,
      ['status', '--porcelain=v1', '--ignored', '--untracked-files=all'],
      'inspect'
    )) === ''
  );
}

export async function checkoutFetched(
  tree: Worktree,
  sha: string,
  allowed: () => Promise<boolean>
) {
  if (!/^[a-f0-9]{40}$/.test(sha) || !(await pristine(tree)) || !(await allowed()) || !linked(tree))
    return false;
  // -B moves only our fresh branch, including for a PR based on an older main. Never force files.
  const result = await git(tree, tree.folder, [
    'checkout',
    '--quiet',
    '--no-overwrite-ignore',
    '-B',
    tree.branch,
    sha
  ]);
  return (
    result !== null &&
    linked(tree) &&
    (await git(tree, tree.folder, ['rev-parse', '--verify', 'HEAD'])) === sha
  );
}
