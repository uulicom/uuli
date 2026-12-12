// What "your commit" is: the refs that hold the user's work and each repo's identity. The git
// scanner and the writing reader both count by it.
import type { RunResult } from '@uuli/platform';

/** Runs git with arguments only; each reader builds it on `gitEnv`. */
export type Git = (args: string[], timeoutMs?: number) => Promise<RunResult>;

/**
 * The refs a reader walks. Never `--all`, whose stash is not committed work. `--ignore-missing`
 * lets a repo with no commit yet read as empty instead of failing.
 */
export const OWN_REFS = ['--ignore-missing', '--branches', '--remotes', '--tags', 'HEAD'];

/** Every git call's environment: HOME is the home being read, with no prompt and no lock. */
export function gitEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0'
  };
  // Either would point git at another home's config.
  delete env.GIT_CONFIG_GLOBAL;
  delete env.XDG_CONFIG_HOME;
  return env;
}

/**
 * Points git at one repo by its `.git` folder, so a broken repo inside another (a home folder kept
 * in git) never reads the outer repo's history as its own.
 */
export function inRepo(repo: string): string[] {
  return ['-C', repo, '--git-dir=.git'];
}

/** Who commits in one repo, lowercased; empty when not set. */
export interface Identity {
  name: string;
  email: string;
}

/** The identity a repo commits under, from its effective config (the repo's own, else global). */
export async function readIdentity(git: Git, repo: string): Promise<Identity> {
  const r = await git([...inRepo(repo), 'config', '--get-regexp', '^user\\.(name|email)$'], 5_000);
  const id: Identity = { name: '', email: '' };
  // The last line of a key wins, as git's own reading of the config does.
  for (const line of r.stdout.split('\n')) {
    const m = /^user\.(name|email) (.*)$/.exec(line.trim());
    if (m) id[m[1] as keyof Identity] = m[2].trim().toLowerCase();
  }
  return id;
}

/** GitHub's and GitLab's hidden addresses: a commit from one carries no real email to match. */
const NO_REPLY = /(?:^|[.@+-])no-?reply(?:[.@+-]|$)/i;

/**
 * Whether a commit's author is this identity: the same email, or a no-reply email under the same
 * name. A namesake with another real email is someone else.
 */
export function isMine(id: Identity, name: string, email: string): boolean {
  const e = email.trim().toLowerCase();
  if (id.email !== '' && e === id.email) return true;
  return id.name !== '' && NO_REPLY.test(e) && name.trim().toLowerCase() === id.name;
}

/**
 * `git log` arguments that narrow it to commits that may be this identity's; `isMine` decides.
 * Empty when the repo has no identity, so the caller reads nothing.
 */
export function authorArgs(id: Identity): string[] {
  const who = [id.email, id.name].filter(Boolean);
  if (who.length === 0) return [];
  // A name or email is matched as written, never as a pattern, in any case.
  return [...who.map((a) => `--author=${a}`), '--fixed-strings', '--regexp-ignore-case'];
}

/**
 * The repo's first commit: the earliest root its own refs reach, ties by hash, so a clone and its
 * source agree. Null when there is none or git cannot read it.
 */
export async function rootCommit(
  git: Git,
  repo: string
): Promise<{ hash: string; at: number } | null> {
  const r = await git([...inRepo(repo), 'log', '--max-parents=0', '--format=%H %at', ...OWN_REFS]);
  if (!r.ok) return null;
  const roots = r.stdout
    .split('\n')
    .map((l) => l.trim().split(' '))
    .filter(([hash, at]) => hash && at)
    .map(([hash, at]) => ({ hash, at: Number(at) * 1000 }))
    .sort((a, b) => a.at - b.at || a.hash.localeCompare(b.hash));
  return roots[0] ?? null;
}

/** The AI tools whose name in a co-author trailer marks a commit. */
const AI_NAME = /claude|anthropic|copilot|codex|openai|cursor|chatgpt|gemini|devin|aider/i;
/** A `Co-authored-by:` trailer line, git's own format, and its value. */
const CO_AUTHOR = /^co-authored-by:(.*)$/i;

/**
 * Whether an AI agent wrote this commit with the user: a `Co-authored-by` trailer names an AI
 * (`aiCoAuthor`). Words in the message itself are never read for it. The writing reader leaves
 * these out of the user's words; the git scanner counts them apart from the user's own hours.
 */
export function aiWrittenCommit(message: string): boolean {
  return message.split('\n').some((line) => {
    const trailer = CO_AUTHOR.exec(line.trim());
    return trailer !== null && aiCoAuthor(trailer[1]);
  });
}

/** Whether one co-author, as a trailer's value ("Claude <noreply@anthropic.com>"), is an AI. */
export function aiCoAuthor(value: string): boolean {
  return AI_NAME.test(value);
}

const WEEK_MS = 7 * 86_400_000;

/**
 * At most `cap` of `list`, spread so every group (a repo) keeps a share of every week since
 * `sinceMs`: a burst in one week can never push out the weeks before it. Each week and group
 * gets an equal share; one with fewer gives what it leaves to the rest. Within one, the kept are
 * spaced evenly over its time. Newest first.
 */
export function spreadByWeek<T>(
  list: T[],
  cap: number,
  sinceMs: number,
  at: (x: T) => number,
  group: (x: T) => string
): T[] {
  const ordered = [...list].sort((a, b) => at(b) - at(a));
  if (ordered.length <= cap) return ordered;
  const buckets = new Map<string, T[]>();
  for (const x of ordered) {
    const k = `${Math.floor(Math.max(0, at(x) - sinceMs) / WEEK_MS)}\n${group(x)}`;
    const b = buckets.get(k);
    if (b) b.push(x);
    else buckets.set(k, [x]);
  }
  // Water-filling: the smallest buckets are kept whole and what they leave goes to the rest.
  const sizes = [...buckets.values()].sort((a, b) => a.length - b.length);
  const take = new Map<T[], number>();
  let left = cap;
  sizes.forEach((b, i) => {
    const share = Math.floor(left / (sizes.length - i));
    const n = Math.min(b.length, share);
    take.set(b, n);
    left -= n;
  });
  // What rounding leaves goes to the largest buckets, one each.
  for (const b of [...sizes].reverse()) {
    if (left <= 0) break;
    if (take.get(b)! < b.length) {
      take.set(b, take.get(b)! + 1);
      left--;
    }
  }
  const kept: T[] = [];
  for (const [b, n] of take) {
    if (n <= 0) continue;
    const step = b.length / n;
    for (let i = 0; i < n; i++) kept.push(b[Math.floor(i * step)]);
  }
  return kept.sort((a, b) => at(b) - at(a));
}
