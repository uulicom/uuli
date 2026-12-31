import { here } from '../words.ts';
import { existsSync, lstatSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { gitEnv } from '@uuli/funnel';
import { run } from '@uuli/platform';
import { cutLine, said, type LiveLine, type LiveRead } from './lines.ts';
import type { Cite } from '../recall/prompt.ts';
import { roots, check, titlesOnlyAt, REFUSED, shown } from './scope.ts';

export type RepoWhat =
  | 'log'
  | 'status'
  | 'changes'
  | 'branches'
  | 'tags'
  | 'worktrees'
  | 'merged'
  | 'resolve'
  | 'show'
  | 'diff'
  | 'blame';
export type RepoQuery = {
  ref?: string;
  target?: string;
  query?: string;
  allRefs?: boolean;
  file?: string;
  skip?: number;
};

export function validRef(value: string) {
  return (
    /^[a-zA-Z0-9_][a-zA-Z0-9_.\/-]{0,199}$/.test(value) &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.endsWith('/') &&
    !value.endsWith('.')
  );
}

export const REPO_MS = 5_000;
export const COMMITS_MAX = 250;

/** Every git call's own flags, before the command. */
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '--no-pager'];

/** The repo `path` is in: the nearest folder at or above it holding `.git`, inside `stop`. */
function repoOf(path: string, stop: string): string | null {
  for (let d = path; d === stop || d.startsWith(stop + sep); d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (d === dirname(d)) break;
  }
  return null;
}

/** A date git reads, or null when it is not one. */
const sinceOf = (s: string | undefined) =>
  s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;

/**
 * `log`: each commit's date, author, subject and files changed. `status`: the branch, ahead and
 * behind, and the changed file names. `changes`: how much each changed file differs from the last
 * commit (`--stat`). Since a date, at most `limit` commits.
 */
export async function repoHistory(
  asked: string,
  what: RepoWhat,
  since: string | undefined,
  limit: number,
  access: AccessChoice | null,
  options: RepoQuery = {}
): Promise<LiveRead> {
  const c = check(asked, access);
  if (!c.ok) return said(REFUSED[c.why]);
  const stop = roots(access).find((r) => c.path === r || c.path.startsWith(r + sep));
  const repo = stop && repoOf(c.path, stop);
  if (!repo) return said('That folder is not in a git repo.');
  const root = check(repo, access);
  if (
    !root.ok ||
    root.path !== repo ||
    titlesOnlyAt(repo, access) ||
    lstatSync(join(repo, '.git')).isSymbolicLink()
  )
    return said('That repository is outside read access.');
  const { ref, target, query, file, allRefs, skip } = options;
  if ([ref, target].some((r) => r !== undefined && !validRef(r)))
    return said('Use a branch, tag or commit ID.');
  if (query && (query.length > 200 || /[\x00-\x1f]/.test(query)))
    return said('Use one line for the search.');
  if (file !== undefined) {
    if (
      !file ||
      file.includes('\\') ||
      file.split('/').some((part) => !part || part === '.' || part === '..')
    )
      return said('Use a repo-relative file.');
    const path = join(repo, file);
    const allowed = check(path, access);
    if (
      !allowed.ok ||
      allowed.path !== path ||
      titlesOnlyAt(path, access) ||
      statSync(path, { throwIfNoEntry: false })?.isDirectory()
    )
      return said('That file is outside read access.');
  }
  const where = shown(repo, c.home);
  const git = (args: string[]) =>
    run(
      'git',
      ['-C', repo, '--git-dir=.git', '--work-tree=.', ...SAFE, '--literal-pathspecs', ...args],
      {
        env: { ...gitEnv(c.home), GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
        timeoutMs: REPO_MS
      }
    );
  const label = `The repo ${basename(repo)}, read just now`;
  const line = (cite: Cite, head: string, text: string): LiveLine => ({
    cite,
    text: '',
    label,
    passage: { passage: text, head, mine: false, file: true }
  });
  const result = (body: string): LiveRead => ({
    heading: `Read just now, on this ${here.computer}`,
    lines: [line(`repo:${where}#${what}`, `Git ${what} · ${where}`, cutLine(body, 12000))],
    notes: []
  });
  const resolveCommit = async (name: string) => {
    const r = await git(['rev-parse', '--verify', '--end-of-options', name + '^{commit}']);
    return r.ok && /^[a-f0-9]{40,64}$/.test(r.stdout.trim()) ? r.stdout.trim() : null;
  };
  if (what === 'resolve') {
    const sha = await resolveCommit(ref ?? 'HEAD');
    return sha ? result(sha) : said('Unknown local revision. Remote-tracking refs may be stale.');
  }
  const revision = ref ? await resolveCommit(ref) : 'HEAD';
  if (!revision) return said('Unknown local revision. Remote-tracking refs may need a fetch.');
  if (what === 'merged') {
    if (!ref || !target) return said('Give both ref and target.');
    const into = await resolveCommit(target);
    if (!into) return said('Unknown target.');
    const r = await git(['merge-base', '--is-ancestor', revision, into]);
    if (r.ok)
      return result(
        `${ref} (${revision.slice(0, 12)}) is an ancestor of ${target} (${into.slice(0, 12)}).`
      );
    const shallow = await git(['rev-parse', '--is-shallow-repository']);
    return r.code === 1 && shallow.ok && shallow.stdout.trim() === 'false'
      ? result(`${ref} is not an ancestor of ${target} locally. Squash and rebase can change IDs.`)
      : said('Ancestry is inconclusive.');
  }
  const paths = file ? ['--', file] : ['--'];
  if (what === 'branches' || what === 'tags' || what === 'worktrees') {
    const r = await git(
      what === 'worktrees'
        ? ['worktree', 'list', '--porcelain']
        : [
            'for-each-ref',
            '--format=%(refname:short) %(objectname:short)',
            ...(ref ? ['--contains=' + revision] : []),
            ...(what === 'tags' ? ['refs/tags'] : ['refs/heads', 'refs/remotes'])
          ]
    );
    return r.ok
      ? result(r.stdout.trim() || 'No matching refs.')
      : said('Git could not list those refs or worktrees.');
  }
  if (what === 'diff' || what === 'show' || what === 'blame') {
    if (!file && what !== 'show') return said('Specify one repo-relative file.');
    const end = target ? await resolveCommit(target) : undefined;
    if (end === null) return said('Unknown target.');
    if (file) {
      for (const rev of [revision, end].filter((r): r is string => !!r)) {
        const entry = await git(['ls-tree', rev, '--', file]);
        if (!entry.ok || (entry.stdout && !/^100[0-7]{3} blob /.test(entry.stdout)))
          return said('Specify one regular file.');
      }
    }
    const flags = [
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--ignore-submodules=all'
    ];
    const args =
      what === 'blame'
        ? ['blame', '--no-textconv', revision, ...paths]
        : what === 'show'
          ? ['show', ...flags, '--format=fuller', ...(file ? [] : ['--stat']), revision, ...paths]
          : ['diff', ...flags, revision, ...(end ? [end] : []), ...paths];
    const r = await git(args);
    return r.ok
      ? result(r.stdout.trimEnd() || 'No differences.')
      : said('Git could not read this revision or file.');
  }
  if (what === 'log') {
    const n = Math.min(COMMITS_MAX, Math.max(1, Math.floor(limit)));
    const from = sinceOf(since);
    const r = await git([
      'log',
      '--no-ext-diff',
      '--no-textconv',
      '--date=short',
      `--max-count=${n}`,
      ...(from ? [`--since=${from}`] : []),
      '--format=%x1e%h%x09%ad%x09%an%x09%s',
      '--name-only',
      ...(skip ? ['--skip=' + skip] : []),
      ...(query ? ['--fixed-strings', '--regexp-ignore-case', '--grep=' + query] : []),
      ...(allRefs ? ['--branches', '--remotes', '--tags'] : [revision]),
      ...paths
    ]);
    if (!r.ok && !r.stdout) return said("Git could not read that repo's history.");
    const commits = r.stdout
      .split('\x1e')
      .map((c) => c.trim())
      .filter(Boolean);
    if (!commits.length) return said('No matching commits in the selected local history.');
    const lines = commits.map((c) => {
      const [head, ...files] = c.split('\n').filter(Boolean);
      const [hash, date, author, subject] = head.split('\t');
      const shownFiles =
        files.slice(0, 12).join(', ') +
        (files.length > 12 ? `, and ${files.length - 12} more` : '');
      return {
        ...line(
          `repo:${where}@${hash}`,
          `Commit · ${where} · ${date}`,
          `${hash} by ${author}: ${cutLine(subject ?? '', 300)}${files.length ? `\nFiles: ${shownFiles}` : ''}`
        ),
        at: date
      };
    });
    return { heading: `Read just now, on this ${here.computer}`, lines, notes: [] };
  }
  if (what === 'status') {
    const r = await git(['status', '--porcelain=v1', '--branch', '--untracked-files=normal']);
    if (!r.ok) return said("Git could not read that repo's state.");
    const rows = r.stdout.split('\n').filter(Boolean);
    const branch = rows[0]?.startsWith('## ') ? rows.shift()!.slice(3) : 'unknown';
    const changed = rows.slice(0, 60).map((l) => l.trim());
    const text = [
      `Branch: ${branch}`,
      changed.length
        ? `Changed: ${changed.join(', ')}${rows.length > 60 ? `, and ${rows.length - 60} more` : ''}`
        : 'Nothing changed since the last commit.'
    ].join('\n');
    return {
      heading: `Read just now, on this ${here.computer}`,
      lines: [line(`repo:${where}#status`, `Repo state · ${where} · read just now`, text)],
      notes: []
    };
  }
  const r = await git(['diff', 'HEAD', '--stat=200', '--no-ext-diff', '--no-textconv']);
  if (!r.ok && !r.stdout) return said("Git could not read that repo's changes.");
  const text = r.stdout.trim() || 'Nothing changed since the last commit.';
  return {
    heading: `Read just now, on this ${here.computer}`,
    lines: [
      line(
        `repo:${where}#changes`,
        `Repo changes · ${where} · against the last commit`,
        cutLine(text, 6000)
      )
    ],
    notes: ['Only the size of each change is read, never the changed lines themselves.']
  };
}
