// The start card chooses one of two local revisions. No command or path comes from the AI.
// docs/decisions/2026-12-17_isolated-worktrees.md
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { run, runGrouped } from '@uuli/platform';
import { treeKey } from '../folder-defaults.ts';
import { readHome } from '../homes.ts';
import { boxMissing, gitFolderOf, SANDBOX_EXEC } from './box.ts';
import { recordDone, recordStart, newId } from './journal.ts';
import { addable } from './write-scope.ts';
import { sessionOf, startSession } from './session.ts';
import { record } from '../diagnostics.ts';

export type Worktree = { source: string; common: string; folder: string; branch: string };
export type StartMode = 'current' | 'head' | 'main' | 'local' | 'resume';

const failure = (message: string) => ({ ok: false as const, message });
const missing =
  'Uuli couldn’t verify this worktree. Check the project and branch or start a new worktree.';
const directory = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync(path) === path;
const location = () => join(realpathSync(readHome()!), 'Uuli Worktrees');

// The project selected in folder settings can itself be a linked checkout.
function commonDir(source: string) {
  const marker = join(source, '.git');
  if (directory(marker)) return marker;
  if (!lstatSync(marker).isFile()) return null;
  const common = gitFolderOf(source);
  if (!common || basename(common) !== '.git' || !directory(common)) return null;
  const reg = readFileSync(marker, 'utf8').trimEnd().slice('gitdir: '.length);
  if (
    dirname(reg) !== join(common, 'worktrees') ||
    !directory(reg) ||
    readFileSync(join(reg, 'gitdir'), 'utf8').trimEnd() !== marker
  )
    return null;
  return common;
}

// This is a hint for the picker. Git verifies the chosen commit again at start.
export function preferredBase(source: string, access: AccessChoice): 'main' | 'local' | 'head' {
  try {
    const repo = addable(source, access);
    if (!repo.ok || repo.kind !== 'code') return 'head';
    const common = commonDir(repo.path);
    if (!common || !addable(dirname(common), access).ok) return 'head';
    const packed = join(common, 'packed-refs');
    const info = lstatSync(packed, { throwIfNoEntry: false });
    const refs = info?.isFile() && info.size <= 4_000_000 ? readFileSync(packed, 'utf8') : '';
    for (const [key, name] of [
      ['main', 'refs/remotes/origin/main'],
      ['local', 'refs/heads/main']
    ] as const) {
      const ref = join(common, name);
      if (lstatSync(ref, { throwIfNoEntry: false })?.isFile() || refs.includes(' ' + name + '\n'))
        return key;
    }
  } catch {
    // No readable main ref. Show the explicit current commit option.
  }
  return 'head';
}

// Check both halves of the Git link. A renamed, replaced or switched checkout cannot inherit a grant.
export function linked(tree: Worktree) {
  try {
    const { source, folder, branch } = tree;
    if (
      !readHome() ||
      dirname(folder) !== location() ||
      !directory(folder) ||
      commonDir(source) !== tree.common
    )
      return false;
    const marker = join(folder, '.git');
    if (!lstatSync(marker).isFile()) return false;
    const reg = join(tree.common, 'worktrees', basename(folder));
    if (!directory(reg) || readFileSync(marker, 'utf8').trimEnd() !== 'gitdir: ' + reg)
      return false;
    const value = (name: string) => readFileSync(join(reg, name), 'utf8').trimEnd();
    return (
      value('gitdir') === marker &&
      realpathSync(join(reg, value('commondir'))) === tree.common &&
      value('HEAD') === 'ref: refs/heads/' + branch
    );
  } catch {
    return false;
  }
}

// Only Git itself may write the new checkout and its registration. This profile is never used
// for chat commands. Disable hooks, external programs, network and global Git configuration.
const profile = `(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (literal "/dev/null") (subpath (param "DEST"))
  (literal (param "WORKTREES")) (subpath (param "REG"))
  (literal (param "HEADS")) (literal (param "LOGS"))
  (literal (param "REF")) (literal (param "LOCK")) (literal (param "LOG")))
(deny process-exec*)
(allow process-exec* (literal "/usr/bin/git")
  (regex #"^/Applications/Xcode[^/]*[.]app/Contents/Developer/usr/(bin|libexec/git-core)/git$")
  (regex #"^/Library/Developer/CommandLineTools/usr/(bin|libexec/git-core)/git$"))`;

async function git(tree: Worktree, cwd: string, args: string[]) {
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
  const root = tree.common;
  const heads = join(root, 'refs', 'heads');
  const logs = join(root, 'logs', 'refs', 'heads');
  const params = {
    DEST: tree.folder,
    WORKTREES: join(root, 'worktrees'),
    REG: join(root, 'worktrees', basename(tree.folder)),
    HEADS: join(heads, 'uuli'),
    LOGS: join(logs, 'uuli'),
    REF: join(heads, tree.branch),
    LOCK: join(heads, tree.branch + '.lock'),
    LOG: join(logs, tree.branch)
  };
  const result = await runGrouped(
    SANDBOX_EXEC,
    [
      '-p',
      profile,
      ...Object.entries(params).flatMap(([k, v]) => ['-D', k + '=' + v]),
      gitPath,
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
      ms: 120_000,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: '/var/empty',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C'
      }
    }
  );

  return result.started && result.code === 0 && !result.timedOut ? result.out.trim() : null;
}

async function create(
  chat: string,
  source: string,
  base: 'main' | 'local' | 'head',
  access: AccessChoice
) {
  const root = location();
  const common = commonDir(source);
  if (!common || !addable(dirname(common), access).ok)
    return failure('Choose a Git checkout whose main project Uuli can access.');
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
  if (
    !directory(root) ||
    source === root ||
    root.startsWith(source + '/') ||
    existsSync(join(root, '.git'))
  )
    return failure(
      'Choose a project outside ~/Uuli Worktrees and check that folder is not a link or repository.'
    );
  const slug =
    basename(source)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, 48) +
    '-' +
    randomBytes(6).toString('hex');
  const tree: Worktree = { source, common, folder: join(root, slug), branch: 'uuli/' + slug };
  const ref =
    base === 'main' ? 'refs/remotes/origin/main' : base === 'local' ? 'refs/heads/main' : 'HEAD';
  const sha = await git(tree, source, ['rev-parse', '--verify', '-q', ref + '^{commit}']);
  if (!sha || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))
    return failure(
      base === 'main'
        ? 'No local origin/main commit is available. Choose the current commit or fetch main first.'
        : 'Uuli needs a local Git commit to start an isolated worktree.'
    );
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
  try {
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
    return { ok: true as const, tree };
  } finally {
    recordDone(step.id, ok);
  }
}

const starting = new Set<string>();
export async function beginWork(chat: string, path: string, mode: StartMode) {
  if (starting.has(chat) || sessionOf(chat))
    return failure('A session is already starting or active in this chat.');
  starting.add(chat);
  const isolated = mode !== 'current';
  let outcome: 'created' | 'resumed' | 'failed' = 'failed';
  try {
    const mem = await memory();
    const access = await mem.getSetting<AccessChoice>('access');
    if (!access?.liveReads || !access.liveWrites || access.privateMode)
      return failure('Enable file access before starting work.');
    if (!isolated) return startSession(chat, path, access);
    const a = addable(path, access);
    if (!a.ok || a.kind !== 'code' || !readHome() || boxMissing())
      return failure('Choose an available Git project on this Mac.');
    let tree: Worktree;
    if (mode === 'resume') {
      const saved = await mem.getSetting<Worktree>(treeKey(chat));
      if (!saved || saved.source !== a.path || !linked(saved)) return failure(missing);
      tree = saved;
    } else {
      const made = await create(chat, a.path, mode, access);
      if (!made.ok) return made;
      tree = made.tree;
      await mem.setSetting(treeKey(chat), tree);
    }
    const now = await mem.getSetting<AccessChoice>('access');
    if (
      !now?.liveReads ||
      !now.liveWrites ||
      now.privateMode ||
      !addable(a.path, now).ok ||
      !linked(tree) ||
      sessionOf(chat)
    )
      return failure(missing);
    const result = startSession(chat, tree.folder, now, Date.now(), tree);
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
