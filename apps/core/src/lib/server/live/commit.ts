// A commit in a work session's repo, on the user's click or their standing yes in the chat: only
// the files Uuli changed in the session, hooks off, the user's own name, never in a repo that signs
// commits unless that signing works without a prompt, and never a push. Undo is a soft reset while
// the commit is still the branch's newest and on no remote. Git runs here, outside the box, with
// fixed arguments: the AI never runs git itself to commit. docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gitEnv } from '@uuli/funnel';
import { forgeProgram, forgeEnvironment, os, run, type RunResult } from '@uuli/platform';
import { validRef } from './repo.ts';
import { readHome, worktreeDesktop } from '../homes.ts';
import { changesDir, recordDone, recordStart, recordUndo, type StepState } from './journal.ts';

const SAFE = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.pager=cat',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--no-pager'
];

const git = async (repo: string, args: string[], input?: string): Promise<RunResult> => {
  if (worktreeDesktop()) {
    const refused = { ok: false, stdout: '', stderr: '', code: null, timedOut: false };
    const program = forgeProgram('git');
    if (!program) return refused;
    const { cwd, env } = forgeEnvironment();
    const filters: string[] = [];
    const local = (argv: string[], text?: string) =>
      run(
        program.file,
        [
          '-C',
          repo,
          '--git-dir=.git',
          ...SAFE,
          '-c',
          'core.hooksPath=' + program.file,
          '-c',
          'maintenance.auto=false',
          '-c',
          'gc.auto=0',
          '-c',
          'submodule.recurse=false',
          ...filters,
          ...argv
        ],
        {
          cwd,
          env: {
            ...env,
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            GIT_NO_LAZY_FETCH: '1',
            GIT_ALLOW_PROTOCOL: ''
          },
          timeoutMs: 30_000,
          ...(text !== undefined ? { input: text } : {})
        }
      );
    // Git for Windows commonly registers LFS system-wide. Leave ordinary
    // files usable, but refuse filtered content without executing the filter.
    if (['status', 'add', 'commit', 'diff'].some((v) => args.includes(v))) {
      const drivers = await local([
        'config',
        '--null',
        '--name-only',
        '--get-regexp',
        '^filter[.].*[.](clean|process)$'
      ]);
      if (!drivers.ok && drivers.code !== 1) return refused;
      for (const key of drivers.stdout.split('\0').filter(Boolean)) {
        if (!/^filter[.][a-zA-Z0-9_-]+[.](clean|process)$/.test(key) || filters.length >= 128)
          return refused;
        filters.push('-c', key + '=', '-c', key.slice(0, key.lastIndexOf('.')) + '.required=true');
      }
    }
    return local(args, input);
  }
  return run('git', ['-C', repo, '--git-dir=.git', ...SAFE, ...args], {
    env: { ...gitEnv(readHome() ?? homedir()), GPG_TTY: '', SSH_ASKPASS: '', GIT_ASKPASS: '' },
    timeoutMs: 30_000,
    ...(input !== undefined ? { input } : {})
  });
};

// Work entirely from local objects until a person authorizes a publish.
// Refuse missing or ambiguous merge bases.
export async function proposedRange(repo: string, head: string, target?: string) {
  const origin = 'refs/remotes/origin/';
  if (!target) {
    const ref = await git(repo, ['symbolic-ref', '-q', origin + 'HEAD']);
    if (!ref.ok || !ref.stdout.startsWith(origin)) return;
    target = ref.stdout.trim().slice(origin.length);
  }
  if (!validRef(target) || !/^[a-f0-9]{40}$/.test(head)) return;
  const tip = await git(repo, ['rev-parse', '--verify', origin + target + '^{commit}']);
  const oid = tip.stdout.trim();
  if (!tip.ok || !/^[a-f0-9]{40}$/.test(oid)) return;
  const base = await git(repo, ['merge-base', '--all', oid, head]);
  const from = base.stdout.trim();
  if (!base.ok || !/^[a-f0-9]{40}$/.test(from)) return;
  return { target, oid, from };
}

export const COMMIT_WORDS = {
  signs:
    'This repo signs its commits, and signing here could ask for a password in a window. Uuli left the commit to you.',
  noName: 'Git has no name and email set for you here, so Uuli made no commit.',
  nothing: 'Nothing Uuli changed in this session is left to commit.',
  theirs:
    'One of these files had your own changes before Uuli changed it, and a commit would carry them too. Uuli left the commit to you.',
  failed: 'Git could not make the commit.',
  stale: 'The work session or its files changed. Review the files again before committing.',
  notNewest: 'This commit is no longer the newest on its branch, so Uuli left it.',
  pushed: 'This commit is on a remote already, so Uuli left it.',
  moved: 'The repo is on another branch now, so Uuli left the commit.'
} as const;

/**
 * Whether signing, when the repo asks for it, works with no prompt: an SSH key file with no
 * passphrase, or a GPG key the agent signs with in batch mode. An agent that may ask in a window
 * (1Password, a smartcard) counts as a prompt.
 */
export async function signingWithoutPrompt(repo: string): Promise<boolean | 'off'> {
  const on = await git(repo, ['config', '--bool', '--get', 'commit.gpgsign']);
  if (on.code === 1 || (on.ok && on.stdout.trim() === 'false')) return 'off';
  if (!on.ok || on.stdout.trim() !== 'true' || os === 'win32') return false;
  const format = (await git(repo, ['config', '--get', 'gpg.format'])).stdout.trim() || 'openpgp';
  const key = (await git(repo, ['config', '--get', 'user.signingkey'])).stdout.trim();
  if (format === 'ssh') {
    if (!key || key.startsWith('key::') || key.startsWith('ssh-')) return false;
    const path = key.replace(/^~(?=\/)/, readHome() ?? homedir()).replace(/\.pub$/, '');
    if (!existsSync(path)) return false;
    const r = await run('ssh-keygen', ['-y', '-P', '', '-f', path], { timeoutMs: 5_000 });
    return r.ok;
  }
  if (format === 'openpgp') {
    const args = ['--batch', '--pinentry-mode', 'error', '--armor', '--detach-sign'];
    const r = await run('gpg', key ? [...args, '--local-user', key] : args, {
      timeoutMs: 5_000,
      input: 'uuli'
    });
    return r.ok;
  }
  return false;
}

/** Bind review to the checkout the user saw, including a detached HEAD. */
// The worktree may contain very large generated directories. Ask Git to
// summarize untracked directories without reading file contents.
export async function workspaceGit(repo: string) {
  const [head, subject, status] = await Promise.all([
    checkout(repo),
    git(repo, ['log', '-1', '--format=%s', '--no-show-signature', '--']),
    git(repo, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=normal'])
  ]);
  return {
    ...head,
    subject: subject.ok ? subject.stdout.trim().slice(0, 180) : '',
    status: status.ok ? status.stdout.trimEnd().split('\n').filter(Boolean) : null
  };
}

export async function checkout(repo: string) {
  const [ref, head] = await Promise.all([
    git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']),
    git(repo, ['rev-parse', '--verify', '-q', 'HEAD'])
  ]);
  return { branch: ref.stdout.trim(), parent: head.stdout.trim() };
}

// Report checkout state against the revision at turn start. Include pre-existing
// edits and new paths explicitly, without reading untracked file contents.
export async function checkoutStats(repo: string, parent: string) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(parent)) return;
  const [diff, added] = await Promise.all([
    git(repo, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--numstat',
      '-z',
      parent,
      '--'
    ]),
    git(repo, ['ls-files', '--others', '--exclude-standard', '-z', '--'])
  ]);
  if (!diff.ok || !added.ok) return;
  const rows = diff.stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((row) => {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
      return match
        ? [
            {
              path: match[3],
              change: match[1] === '-' ? 'Binary' : '+' + match[1] + ' −' + match[2]
            }
          ]
        : [];
    });
  for (const path of added.stdout.split('\0')) if (path) rows.push({ path, change: 'New' });
  return rows;
}

/** Files with changes, or null if Git could not give the full list. */
export async function dirtyNow(repo: string, paths?: string[]): Promise<Set<string> | null> {
  const status = await gitStatus(repo, paths);
  return status && new Set(status.keys());
}

// A direct preview uses the selected originals, never worktree links.
export async function ignoredProjectFiles(repo: string, paths: string[]) {
  if (!paths.length) return true;
  const result = await git(repo, [
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '-z',
    '--',
    ...paths
  ]);
  const ignored = new Set(result.stdout.split('\0'));
  return result.ok && paths.every((path) => ignored.has(path));
}

export async function gitStatus(repo: string, paths?: string[]) {
  const r = await git(repo, [
    'status',
    '--porcelain=v1',
    '--no-renames',
    '-z',
    '--untracked-files=all',
    ...(paths?.length ? ['--', ...paths] : [])
  ]);
  const out = new Map<string, string>();
  if (!r.ok || (r.stdout && !r.stdout.endsWith('\0'))) return null;
  const parts = r.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const path = p.slice(3);
    out.set(path, out.has(path) ? 'conflict' : p.slice(0, 2));
  }
  return out;
}

export type Committed =
  | { ok: true; sha: string; branch: string; files: number; step: string }
  | { ok: false; message: string };

/** Commits exactly `files` (relative to `repo`) with `message`, journaled for Undo. */
export async function commitFiles(opts: {
  repo: string;
  files: string[];
  message: string;
  set: string;
  chat: string;
  stillCurrent: (branch: string, parent: string) => boolean;
}): Promise<Committed> {
  const { repo } = opts;
  const files = [...new Set(opts.files)].sort();
  if (!files.length) return { ok: false, message: COMMIT_WORDS.nothing };
  const signing = await signingWithoutPrompt(repo);
  if (signing === false) return { ok: false, message: COMMIT_WORDS.signs };
  const name = (await git(repo, ['config', '--get', 'user.name'])).stdout.trim();
  const email = (await git(repo, ['config', '--get', 'user.email'])).stdout.trim();
  if (!name || !email) return { ok: false, message: COMMIT_WORDS.noName };
  const { branch, parent } = await checkout(repo);
  const message =
    opts.message.replace(/\r\n?/g, '\n').trim().slice(0, 2_000) || 'Changes made with Uuli';
  if (!opts.stillCurrent(branch, parent)) return { ok: false, message: COMMIT_WORDS.stale };
  const step = recordStart({
    set: opts.set,
    chat: opts.chat,
    kind: 'commit',
    path: repo,
    before: null,
    after: null,
    bytes: 0,
    changed: files
  });
  // Use the same literal list for staging and committing, even beyond the OS argument limit.
  const list = join(changesDir(), step.id + '.paths');
  const paths = ['--pathspec-from-file=' + list, '--pathspec-file-nul'];
  writeFileSync(list, files.join('\0') + '\0', { flag: 'wx', mode: 0o600 });
  let commit;
  try {
    const add = await git(repo, ['add', '-A', ...paths]);
    if (add.ok) {
      const current = await checkout(repo);
      if (!opts.stillCurrent(current.branch, current.parent)) {
        recordDone(step.id, false);
        return { ok: false, message: COMMIT_WORDS.stale };
      }
    }
    commit = add.ok
      ? await git(
          repo,
          [
            ...(signing === 'off' ? ['-c', 'commit.gpgsign=false'] : []),
            'commit',
            '--no-verify',
            '--only',
            '-q',
            '-F',
            '-',
            ...paths
          ],
          message
        )
      : add;
  } finally {
    unlinkSync(list);
  }
  if (!commit.ok) {
    recordDone(step.id, false);
    return { ok: false, message: COMMIT_WORDS.failed };
  }
  const sha = (await git(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  recordDone(step.id, true, { commit: { sha, branch, parent } });
  return { ok: true, sha, branch, files: files.length, step: step.id };
}

/**
 * Undo of a commit: a soft reset to its parent, while it is the newest and pushed nowhere. The files
 * it held are then unstaged too, as they were before Uuli added them, so each file's own Undo leaves
 * the repo exactly as it was.
 */
export async function undoCommit(
  s: StepState
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (s.published) return { ok: false, message: COMMIT_WORDS.pushed };
  const c = s.commit;
  if (!c) return { ok: false, message: COMMIT_WORDS.failed };
  const head = (await git(s.path, ['rev-parse', 'HEAD'])).stdout.trim();
  if (head !== c.sha) return { ok: false, message: COMMIT_WORDS.notNewest };
  const branch = (await git(s.path, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim();
  if (branch !== c.branch) return { ok: false, message: COMMIT_WORDS.moved };
  const remote = await git(s.path, ['branch', '-r', '--contains', c.sha]);
  if (remote.stdout.trim()) return { ok: false, message: COMMIT_WORDS.pushed };
  const held = (
    await git(s.path, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--root', c.sha])
  ).stdout
    .split('\0')
    .filter(Boolean);
  const r = c.parent
    ? await git(s.path, ['reset', '--soft', c.parent])
    : await git(s.path, ['update-ref', '-d', 'HEAD']);
  if (!r.ok) return { ok: false, message: COMMIT_WORDS.failed };
  if (held.length) {
    const args = c.parent ? ['reset', '-q'] : ['rm', '--cached', '-q', '-r', '--ignore-unmatch'];
    const unstaged = await git(
      s.path,
      [...args, '--pathspec-from-file=-', '--pathspec-file-nul'],
      held.join('\0') + '\0'
    );
    if (!unstaged.ok) return { ok: false, message: COMMIT_WORDS.failed };
  }
  recordUndo(s.id, true);
  return { ok: true };
}

/** Whether `repo` holds a git folder. */
export const isRepo = (repo: string): boolean => existsSync(join(repo, '.git'));

// Only the exact literal paths selected by the user. Never run a repo's external diff driver.
export async function selectedDiff(repo: string, parent: string, files: string[]) {
  const args = ['--', ...files];
  const [diff, untracked] = await Promise.all([
    parent
      ? git(repo, [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--no-color',
          '--unified=1',
          parent,
          ...args
        ])
      : Promise.resolve({ ok: true, stdout: '' }),
    git(repo, ['ls-files', '--others', '--exclude-standard', '-z', ...args])
  ]);
  if (!diff.ok || !untracked.ok) return null;
  return { patch: diff.stdout, added: new Set(untracked.stdout.split('\0').filter(Boolean)) };
}

// Revert from an exact regular-file blob. Reject lossy UTF-8 reads, executable
// mode changes and large or binary payloads that cannot be reviewed here.
export async function originalText(repo: string, parent: string, file: string, mode: number) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(parent)) return;
  const entry = await git(repo, ['ls-tree', '-lz', parent, '--', file]);
  const row = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t([^\0]+)\0$/.exec(entry.stdout);
  if (
    !entry.ok ||
    !row ||
    row[4] !== file ||
    Number(row[3]) > 1_000_000 ||
    (row[1] === '100755') !== !!(mode & 0o111)
  )
    return;
  const blob = await git(repo, ['cat-file', 'blob', row[2]]);
  if (
    !blob.ok ||
    /[\0\uFFFD]/.test(blob.stdout) ||
    Buffer.byteLength(blob.stdout) !== Number(row[3])
  )
    return;
  return blob.stdout;
}

// A native branch can include commits outside Uuli. Show their actual range
// before a push and reject unrelated histories, replacement objects and empty ranges.
export async function nativeRange(repo: string, head: string, base?: string) {
  const oid = /^[a-f0-9]{40}$/;
  if (!oid.test(head) || (base !== undefined && !oid.test(base))) return;
  if (base === undefined) {
    for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/heads/main']) {
      const result = await git(repo, ['merge-base', ref, head]);
      if (result.ok && oid.test(result.stdout.trim())) {
        base = result.stdout.trim();
        break;
      }
    }
  }
  if (!base || head === base || !(await git(repo, ['merge-base', '--is-ancestor', base, head])).ok)
    return;
  const [commits, paths] = await Promise.all([
    git(repo, ['rev-list', '--count', base + '..' + head, '--']),
    git(repo, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '-z',
      base,
      head,
      '--'
    ])
  ]);
  if (
    !commits.ok ||
    !/^[1-9]\d*$/.test(commits.stdout.trim()) ||
    !paths.ok ||
    !paths.stdout.endsWith('\0')
  )
    return;
  const files = paths.stdout.split('\0').filter(Boolean);
  return {
    base,
    count: commits.stdout.trim(),
    paths:
      files
        .slice(0, 20)
        .map((p) => JSON.stringify(p))
        .join('\n') + (files.length > 20 ? '\n… and ' + (files.length - 20) + ' more' : '')
  };
}
