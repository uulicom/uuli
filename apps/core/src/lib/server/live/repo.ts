// A chat's repo tool: the recent history, the working state or the size of the changes of a repo
// on this Mac, read with git and never a patch. Git runs with hooks, fsmonitor, the pager, external
// diff and textconv off and no optional lock, so a cloned repo's config cannot start a program.
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { gitEnv } from '@uuli/funnel';
import { run } from '@uuli/platform';
import { cutLine, said, withoutSecrets, type LiveLine, type LiveRead } from './lines.ts';
import type { Cite } from '../recall/prompt.ts';
import { check, REFUSED, shown } from './scope.ts';

export const REPO_MS = 5_000;
export const COMMITS_MAX = 50;

/** Every git call's own flags, before the command. */
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '--no-pager'];

/** The repo `path` is in: the nearest folder at or above it holding `.git`, inside `stop`. */
function repoOf(path: string, stop: string): string | null {
  for (let d = path; d.startsWith(stop); d = dirname(d)) {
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
  what: 'log' | 'status' | 'changes',
  since: string | undefined,
  limit: number,
  access: AccessChoice | null
): Promise<LiveRead> {
  const c = check(asked, access);
  if (!c.ok) return said(REFUSED[c.why]);
  const repo = repoOf(c.path, c.homeReal);
  if (!repo) return said('That folder is not in a git repo.');
  const where = shown(repo, c.home);
  const git = (args: string[]) =>
    run('git', ['-C', repo, ...SAFE, ...args], {
      env: gitEnv(c.home),
      timeoutMs: REPO_MS
    });
  const label = `The repo ${basename(repo)}, read just now`;
  const line = (cite: Cite, head: string, text: string): LiveLine => ({
    cite,
    text: '',
    label,
    passage: { passage: text, head, mine: false, file: true }
  });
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
      '--name-only'
    ]);
    if (!r.ok && !r.stdout) return said("Git could not read that repo's history.");
    const commits = r.stdout
      .split('\x1e')
      .map((c) => c.trim())
      .filter(Boolean);
    if (!commits.length)
      return said(from ? `No commits since ${from}.` : 'The repo has no commits yet.');
    const lines = commits.map((c) => {
      const [head, ...files] = c.split('\n').filter(Boolean);
      const [hash, date, author, subject] = head.split('\t');
      const shownFiles =
        files.slice(0, 12).join(', ') +
        (files.length > 12 ? `, and ${files.length - 12} more` : '');
      const { lines: clean } = withoutSecrets([cutLine(subject ?? '', 300)]);
      return {
        ...line(
          `repo:${where}@${hash}`,
          `Commit · ${where} · ${date}`,
          `${hash} by ${author}: ${clean[0]}${files.length ? `\nFiles: ${shownFiles}` : ''}`
        ),
        at: date
      };
    });
    return { heading: 'Read just now, on this Mac', lines, notes: [] };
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
      heading: 'Read just now, on this Mac',
      lines: [line(`repo:${where}#status`, `Repo state · ${where} · read just now`, text)],
      notes: []
    };
  }
  const r = await git(['diff', 'HEAD', '--stat=200', '--no-ext-diff', '--no-textconv']);
  if (!r.ok && !r.stdout) return said("Git could not read that repo's changes.");
  const text = r.stdout.trim() || 'Nothing changed since the last commit.';
  return {
    heading: 'Read just now, on this Mac',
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
