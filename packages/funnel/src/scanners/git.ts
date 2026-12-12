// Git: the repos in the picked folders, your commits in each over 90 days and
// how many lines they changed in which top folders, the hours and weekdays you
// commit, the languages and dependency names of your busiest repos, who owns
// each repo where it is hosted, and your commit subjects for topics. Never code.
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { WEEKDAYS, dayOf, type MissedWhy, type RawItem, type RepoFacts } from '@uuli/contract';
import { cloudOnly, findTool, os, pathDirs } from '@uuli/platform';
import { mapLimit, run } from '../util/exec.ts';
import {
  DAY_MS,
  cloudNotRead,
  exists,
  fmt,
  list,
  missedWhy,
  noFolderRead,
  ranMissed,
  tildePath,
  type ListFailure
} from '../util/fs.ts';
import {
  OWN_REFS,
  aiCoAuthor,
  aiWrittenCommit,
  authorArgs,
  gitEnv,
  inRepo,
  isMine,
  readIdentity,
  rootCommit,
  spreadByWeek,
  type Git,
  type Identity
} from '../util/git-commits.ts';
import { GENERIC_PATH_WORDS, tokensFromPath } from '../tokens.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../types.ts';
import { languageCounts, manifestPaths, repoDependencies } from './code-facts.ts';

/** Repos (by your commits) whose languages and dependencies are read. */
export const TOP_REPOS = 20;
/** Commit subjects kept for topics and recall, spread over the 90 days' weeks and repos. */
export const MAX_SUBJECTS = 2_000;
/** Folders a repo item names as where most of your lines changed. */
const TOP_FOLDERS = 3;

/**
 * A real git binary. On the Mac, /usr/bin/git is only used when the developer
 * tools are installed, since otherwise it opens an install dialog. Elsewhere,
 * the git on the user's PATH.
 */
export async function findGit(): Promise<string | null> {
  if (os !== 'darwin') {
    const tool = findTool('git', await pathDirs());
    // git is a program of its own, never a script behind a launcher.
    return tool && tool.args.length === 0 ? tool.file : null;
  }
  for (const p of ['/opt/homebrew/bin/git', '/usr/local/bin/git']) if (await exists(p)) return p;
  const xcode = await run('/usr/bin/xcode-select', ['-p'], { timeoutMs: 5_000 });
  return xcode.ok && xcode.stdout.trim() ? '/usr/bin/git' : null;
}
const MAX_DEPTH = 5;
const SKIP_DIRS = new Set([
  'Library',
  'node_modules',
  '.Trash',
  'target',
  'DerivedData',
  'Pods',
  'vendor',
  'dist',
  'build'
]);

/**
 * Repos under `root`: folders holding a `.git` folder at most five levels
 * down. Skips hidden folders (so .claude/worktrees), Library, node_modules,
 * .Trash and build output. A repo with any of its `gitFiles` kept only in the
 * cloud (a clone inside OneDrive) is left out and counted in `cloud`, since
 * running git there would download them. A folder under `root` that cannot be listed is in
 * `unread`, with why; `root`'s own failure is `rootStatus`.
 */
export async function findRepos(
  root: string,
  log: (m: string) => void = () => {},
  findCloudOnly: typeof cloudOnly = cloudOnly
): Promise<{
  repos: string[];
  cloud: number;
  rootStatus: 'ok' | ListFailure;
  /** The cloud check could not run, so no repo under `root` was read. */
  checkFailed: boolean;
  unread: { dir: string; why: MissedWhy }[];
}> {
  const repos: string[] = [];
  const unread: { dir: string; why: MissedWhy }[] = [];
  let rootStatus: 'ok' | ListFailure = 'ok';
  const walk = async (dir: string, depth: number): Promise<void> => {
    const r = await list(dir);
    if (!r.ok) {
      const why = missedWhy(r.reason);
      if (dir === root) rootStatus = r.reason;
      else if (why) unread.push({ dir, why });
      return;
    }
    const subdirs: string[] = [];
    for (const e of r.entries) {
      if (e.name === '.git' && e.isDirectory()) repos.push(dir);
      else if (
        e.isDirectory() &&
        !e.isSymbolicLink() &&
        !e.name.startsWith('.') &&
        !SKIP_DIRS.has(e.name) &&
        depth + 1 < MAX_DEPTH
      )
        subdirs.push(join(dir, e.name));
    }
    await mapLimit(subdirs, 8, (d) => walk(d, depth + 1));
  };
  await walk(root, 0);
  const checked = await mapLimit(repos, 8, async (repo) => ({ repo, files: await gitFiles(repo) }));
  const online = await findCloudOnly(checked.flatMap((c) => c.files));
  if (online.failed) {
    // Every repo counts as online only, so none is run; the line says the check failed.
    log(cloudNotRead('repos', repos.length, { checkFailed: true }));
    return { repos: [], cloud: 0, rootStatus, checkFailed: true, unread };
  }
  const local = checked.filter((c) => !c.files.some((p) => online.has(p))).map((c) => c.repo);
  return {
    repos: local,
    cloud: repos.length - local.length,
    rootStatus,
    checkFailed: false,
    unread
  };
}

/**
 * The files in a repo the scan's git commands read: `.git/HEAD` and `.git/index`, which every
 * command reads, and each pack and pack index in `.git/objects/pack`, where `git log` finds the
 * commits. Listing the pack folder reads names only and downloads nothing. Loose objects are not
 * asked about: a repo can hold thousands.
 */
async function gitFiles(repo: string): Promise<string[]> {
  const dotGit = join(repo, '.git');
  const packDir = join(dotGit, 'objects', 'pack');
  const r = await list(packDir);
  const packs = r.ok
    ? r.entries
        .filter((e) => e.isFile() && /\.(pack|idx)$/.test(e.name))
        .map((e) => join(packDir, e.name))
    : [];
  return [join(dotGit, 'HEAD'), join(dotGit, 'index'), ...packs];
}

/**
 * Where a repo is hosted and who owns it there, from its remote's address in `.git/config`
 * (origin first, else the first remote): "git@github.com:Acme-Co/site.git" is github.com and
 * Acme-Co. Null with no remote, or one on this Mac.
 */
export function remoteOwner(url: string): { host: string; owner: string } | null {
  const m =
    /^(?:[\w.+-]+@)?([\w.-]+\.[a-z]{2,}):(?!\/\/)([^/\s]+)\/[^\s]+$/i.exec(url) ??
    /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([\w.-]+\.[a-z]{2,})(?::\d+)?\/([^/\s]+)\/[^\s]+$/i.exec(
      url
    );
  return m ? { host: m[1].toLowerCase(), owner: m[2] } : null;
}

async function repoRemote(repo: string): Promise<{ host: string; owner: string } | null> {
  let dir = join(repo, '.git');
  let text = await readFile(join(dir, 'config'), 'utf8').catch(() => null);
  if (text === null) {
    // A worktree's .git is a file naming the real folder.
    const pointer = await readFile(dir, 'utf8').catch(() => '');
    const m = /^gitdir:\s*(.+)$/m.exec(pointer);
    if (!m) return null;
    dir = m[1].trim().replace(/\/worktrees\/[^/]+$/, '');
    text = await readFile(join(dir, 'config'), 'utf8').catch(() => null);
    if (text === null) return null;
  }
  const remotes = [...text.matchAll(/\[remote "([^"]+)"\]([^[]*)/g)].map((m) => ({
    name: m[1],
    url: /^\s*url\s*=\s*(.+)$/m.exec(m[2])?.[1].trim() ?? ''
  }));
  const pick = remotes.find((r) => r.name === 'origin') ?? remotes[0];
  return pick ? remoteOwner(pick.url) : null;
}

/** The repo's name: its own folder unless generic, then the nearest meaningful parent. */
export function repoLabel(repo: string, root: string): string {
  const parts = [basename(root), ...relative(root, repo).split(sep).filter(Boolean)];
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!GENERIC_PATH_WORDS.has(parts[i].toLowerCase())) return parts[i];
  }
  return basename(repo);
}

export function repoTokens(repo: string, root: string): string[] {
  // tokensFromPath reads `/` between folders, which Windows writes as `\`.
  const rel = relative(root, repo).split(sep).join('/');
  return tokensFromPath(rel || basename(repo));
}

/** One of your commits, as one repo's log gave it. */
interface OwnCommit {
  hash: string;
  at: number;
  subject: string;
  /** Made with an AI agent: an AI co-author trailer (`aiCoAuthor`). */
  agent: boolean;
}

/** One commit of a `git log` read by `LOG_FORMAT` or, on older git, `LOG_FORMAT_OLD`. */
export interface LoggedCommit {
  hash: string;
  at: string;
  name: string;
  email: string;
  subject: string;
  agent: boolean;
}

/** Hash, author time, name, email, subject and the co-author trailers' values, one line each. */
export const LOG_FORMAT =
  '--format=%H%x1f%at%x1f%an%x1f%ae%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1e)';
/** For git before 2.22, which prints the trailers placeholder as it is: the whole message. */
export const LOG_FORMAT_OLD = '--format=%H%x1f%at%x1f%an%x1f%ae%x1f%B%x1d';

/**
 * Reads a log written by `LOG_FORMAT`, or with `old` by `LOG_FORMAT_OLD`. A commit is the
 * agent's when a co-author is an AI, or, from the whole message, when `aiWrittenCommit` says so.
 */
export function parseLog(out: string, old = false): LoggedCommit[] {
  const list: LoggedCommit[] = [];
  for (const rec of out.split(old ? '\x1d' : '\n')) {
    const [hash, at, name, email, rest = '', trailers = ''] = rec.replace(/^\n/, '').split('\x1f');
    if (!hash || !at) continue;
    const subject = old ? (rest.trim().split('\n')[0] ?? '') : rest;
    const agent = old ? aiWrittenCommit(rest) : trailers.split('\x1e').some(aiCoAuthor);
    list.push({ hash, at, name: name ?? '', email: email ?? '', subject: subject.trim(), agent });
  }
  return list;
}

/** What one repo's own reads gave. */
interface RepoRead {
  repo: string;
  root: string;
  /** The repo's path from the home folder: the repo item's key. */
  key: string;
  id: Identity;
  rootHash: string | null;
  /** Your commits in the window, by the identity this repo commits under. */
  mine: OwnCommit[];
  /** The last commit by anyone, 0 when none. */
  lastAny: number;
  /** Your earliest commit ever, null when none. */
  firstMine: number | null;
}

/** Copies of one history (the same first commit), counted as one repo named after `lead`. */
interface RepoGroup {
  lead: RepoRead;
  members: RepoRead[];
}

/** Where a commit's repo is named, so a rule that hides the repo hides its commits too. */
interface CommitRepo {
  label: string;
  path: string;
  tokens: string[];
  topFolders: string;
}

/** The scan's 90 days, ending at its now. */
interface ScanWindow {
  sinceMs: number;
  untilMs: number;
}

/** Merge commits say which branch, not what the work was. */
export function isMergeSubject(subject: string): boolean {
  return /^Merge (?:branch|pull request|remote-tracking branch|tag) /.test(subject);
}

export const gitScanner: Scanner = {
  kind: 'git',
  label: 'Your code',
  reads:
    'Which git repos are in the folders you pick, when you committed, what your commit messages say and how many lines they changed in which folders, and the languages and libraries your busiest repos use. Never the code.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const gitPath = await findGit();
    if (!gitPath) throw new ScanSkipped('Git is not installed');
    const env = gitEnv(ctx.home);
    const git: Git = (args, timeoutMs = 20_000) => run(gitPath, args, { env, timeoutMs });
    // A repo whose second read also fails, or a folder that two picked folders both hold, is
    // named once.
    ctx = { ...ctx, missed: namedOnce(ctx.missed) };

    const found: { repo: string; root: string }[] = [];
    const seen = new Set<string>();
    let readable = 0;
    const failures: ListFailure[] = [];
    let cloud = 0;
    const missed = (path: string, why: MissedWhy) => ctx.missed(tildePath(path, ctx.home), why);
    for (const root of ctx.folders) {
      const r = await findRepos(root, ctx.log);
      if (r.rootStatus === 'ok') readable++;
      else failures.push(r.rootStatus);
      // A picked folder not read at all is named alone, never with the folders inside it.
      const rootWhy =
        r.rootStatus !== 'ok' ? missedWhy(r.rootStatus) : r.checkFailed ? 'unreadable' : null;
      if (rootWhy) missed(root, rootWhy);
      else for (const u of r.unread) missed(u.dir, u.why);
      for (const repo of r.repos) {
        if (seen.has(repo)) continue;
        seen.add(repo);
        found.push({ repo, root });
      }
      cloud += r.cloud;
    }
    if (readable === 0) throw new ScanSkipped(noFolderRead(failures));
    if (cloud > 0) ctx.log(cloudNotRead('repos', cloud));

    // Every log stops at the scan's now, so a scan at a past day sees no later commit.
    const w: ScanWindow = { sinceMs: ctx.now.getTime() - 90 * DAY_MS, untilMs: ctx.now.getTime() };
    const reads = await mapLimit(found, 6, (f) => readRepo(git, f.repo, f.root, w, ctx));
    const groups = await groupClones(
      git,
      reads.filter((r): r is RepoRead => r !== null)
    );
    const read = await mapLimit(groups, 6, (g) => readGroup(git, g, w, ctx));

    const items = read.map((r) => r.repo);
    items.sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key));
    items.push(...(await repoMakeup(items, found, ctx, git)));
    items.push(...read.flatMap((r) => r.rhythm));

    // Commit subjects, for topics and recall: what the work was about. Past the cap, each repo
    // keeps a share of every week, and the user's own commits a share apart from the agent's, so
    // a burst never pushes out the weeks before it. The counts above saw every commit.
    const commits = new Map<string, OwnCommit & { repo: CommitRepo }>();
    for (const r of read)
      for (const c of r.commits) if (!commits.has(c.hash)) commits.set(c.hash, c);
    const subjects = spreadByWeek(
      [...commits.values()].filter((c) => c.subject && !isMergeSubject(c.subject)),
      MAX_SUBJECTS,
      w.sinceMs,
      (c) => c.at,
      (c) => `${c.repo.path}\n${c.agent ? 'agent' : 'own'}`
    );
    for (const c of subjects) {
      const where = c.repo.topFolders ? `, most in ${c.repo.topFolders}` : '';
      const facts: NonNullable<RawItem['facts']> = { repo: c.repo.label };
      if (c.agent) facts.agent = true;
      items.push({
        source: 'git',
        kind: 'commit',
        key: c.hash,
        label: c.subject.length > 80 ? `${c.subject.slice(0, 79).trimEnd()}…` : c.subject,
        text: `A commit to ${c.repo.label} on ${dayOf(c.at)}${c.agent ? ', made with an AI agent' : ''}, in ${c.repo.path}${where}.`,
        weight: 1,
        at: new Date(c.at).toISOString(),
        facts,
        tokens: [...new Set([...c.repo.tokens, ...tokensFromPath(c.repo.label)])],
        body: c.subject
      });
    }
    return items;
  },
  summarize(items) {
    const repos = items.filter((i) => i.kind === 'repo');
    const commits = repos.reduce((sum, r) => sum + r.weight, 0);
    return `Read ${fmt(repos.length)} repos and ${fmt(commits)} of your commits`;
  }
};

/**
 * One repo's reads: who commits there, its first commit, your commits in the window, its last
 * commit and your earliest. A repo whose log fails is named as not read and gives no item, since
 * its "no commits by you" would be false.
 */
async function readRepo(
  git: Git,
  repo: string,
  root: string,
  w: ScanWindow,
  ctx: ScanContext
): Promise<RepoRead | null> {
  const key = tildePath(repo, ctx.home);
  const id = await readIdentity(git, repo);
  const who = authorArgs(id);
  const before = `--before=${new Date(w.untilMs).toISOString()}`;
  const since = `--since=${new Date(w.sinceMs).toISOString()}`;
  const [first, newLog, lastR, ownR] = await Promise.all([
    rootCommit(git, repo),
    git([...inRepo(repo), 'log', ...OWN_REFS, since, before, LOG_FORMAT]),
    git([...inRepo(repo), 'log', ...OWN_REFS, before, '-1', '--format=%at']),
    // With no identity nothing is yours, so the log is not run.
    who.length > 0
      ? git([...inRepo(repo), 'log', ...OWN_REFS, before, ...who, '--format=%at%x1f%an%x1f%ae'])
      : null
  ]);
  // A git too old for the trailers placeholder prints it as it is, or refuses it: read whole
  // messages instead. A log that ran out of time is not run again.
  const old = newLog.ok ? newLog.stdout.includes('%(trailers') : !newLog.timedOut;
  const logR = old
    ? await git([...inRepo(repo), 'log', ...OWN_REFS, since, before, LOG_FORMAT_OLD])
    : newLog;
  // A repo with no commits yet answers with nothing, not a failure.
  const failed = !logR.ok ? logR : !lastR.ok ? lastR : null;
  if (failed) {
    ctx.missed(key, ranMissed(failed));
    return null;
  }
  const mine: OwnCommit[] = [];
  for (const c of parseLog(logR.stdout, old)) {
    if (!isMine(id, c.name, c.email)) continue;
    const ms = Number(c.at) * 1000;
    // git filters on the committer date; the author date decides here.
    if (ms < w.sinceMs || ms > w.untilMs) continue;
    mine.push({ hash: c.hash, at: ms, subject: c.subject, agent: c.agent });
  }
  let firstMine: number | null = null;
  if (ownR && !ownR.ok) ctx.missed(key, ranMissed(ownR));
  for (const line of ownR?.ok ? ownR.stdout.split('\n') : []) {
    const [at, name, email] = line.split('\x1f');
    if (!at || !isMine(id, name ?? '', email ?? '')) continue;
    firstMine = Math.min(firstMine ?? Infinity, Number(at) * 1000);
  }
  const lastAny = Number(lastR.stdout.trim()) * 1000 || 0;
  return { repo, root, key, id, rootHash: first?.hash ?? null, mine, lastAny, firstMine };
}

/**
 * Repos that share a first commit are copies of one history (a clone, a second checkout), so
 * their commits are counted once. A repo with no commit shares history with none.
 */
async function groupClones(git: Git, reads: RepoRead[]): Promise<RepoGroup[]> {
  const byRoot = new Map<string, RepoRead[]>();
  const groups: RepoRead[][] = [];
  for (const r of [...reads].sort((a, b) => a.key.localeCompare(b.key))) {
    const same = r.rootHash === null ? undefined : byRoot.get(r.rootHash);
    if (same) same.push(r);
    else {
      groups.push([r]);
      if (r.rootHash !== null) byRoot.set(r.rootHash, groups[groups.length - 1]);
    }
  }
  return mapLimit(groups, 6, async (members) => ({ lead: await leadOf(git, members), members }));
}

/**
 * The copy a group is named after: the first, by path, that is not a clone of another member
 * (its origin is that member's folder). With every member a clone of another, the first.
 */
async function leadOf(git: Git, members: RepoRead[]): Promise<RepoRead> {
  if (members.length === 1) return members[0];
  const paths = new Set(members.map((m) => m.repo));
  for (const m of members) {
    const r = await git([...inRepo(m.repo), 'config', '--get', 'remote.origin.url'], 5_000);
    const origin = r.ok ? localPath(r.stdout.trim(), m.repo) : null;
    if (origin === null || !paths.has(origin)) return m;
  }
  return members[0];
}

/** A remote's URL as a folder on this computer; null for a remote on another one. */
function localPath(url: string, repo: string): string | null {
  const path = url.replace(/^file:\/\//, '');
  // ssh and https remotes, and git's own host:path form, name another computer.
  if (path === '' || (!isAbsolute(path) && /^[^/\\]+:/.test(path))) return null;
  return resolve(repo, path).replace(/[/\\]\.git[/\\]?$/, '');
}

/** A count and its word: "1 commit", "1,234 commits". */
const counted = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;

/**
 * One group's items: the repo (commits over every copy counted once), its hour and weekday rhythm
 * (carrying the repo's name, path and top folders so the door hides them with it), and your commits.
 */
async function readGroup(
  git: Git,
  { lead, members }: RepoGroup,
  w: ScanWindow,
  ctx: ScanContext
): Promise<{ repo: RawItem; rhythm: RawItem[]; commits: (OwnCommit & { repo: CommitRepo })[] }> {
  const label = repoLabel(lead.repo, lead.root);
  const byHash = new Map<string, OwnCommit>();
  for (const m of members) for (const c of m.mine) if (!byHash.has(c.hash)) byHash.set(c.hash, c);
  const mine = [...byHash.values()];

  const lines: LineCounts = { added: 0, removed: 0, byFolder: new Map() };
  const uncounted = new Set(byHash.keys());
  for (const m of members) {
    if (m.mine.length === 0 || uncounted.size === 0) continue;
    const why = await linesChanged(git, m, w, uncounted, lines);
    if (why) ctx.missed(m.key, why);
  }
  const changed = lines.added + lines.removed;
  const topFolders = [...lines.byFolder]
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_FOLDERS)
    .map(([folder]) => folder)
    .join(', ');

  const lastAny = Math.max(0, ...members.map((m) => m.lastAny));
  const lastMine = mine.reduce((max, c) => Math.max(max, c.at), 0);
  const last = lastMine || lastAny;
  const lastDay = last ? dayOf(last) : null;
  // The first of your commits in the window, so a count says the days it covers, not only 90.
  const firstDay =
    mine.length > 0 ? dayOf(mine.reduce((min, c) => Math.min(min, c.at), Infinity)) : null;
  const firstEver = Math.min(...members.map((m) => m.firstMine ?? Infinity));
  const facts: RepoFacts = { commits90d: mine.length };
  // Commits an AI agent made with the user: still theirs, but not their own hours.
  const agentCount = mine.filter((c) => c.agent).length;
  if (agentCount > 0) facts.agentCommits90d = agentCount;
  if (firstDay) facts.firstCommit = firstDay;
  facts.lastCommit = lastDay;
  // Who owns the repo where it is hosted: one of the signals life buckets are found from.
  const remote = await repoRemote(lead.repo);
  if (remote) {
    facts.owner = remote.owner;
    facts.host = remote.host;
  }
  let linesText = '';
  if (changed > 0) {
    facts.linesAdded90d = lines.added;
    facts.linesRemoved90d = lines.removed;
    facts.topFolders = topFolders;
    linesText = `, ${counted(changed, 'line', 'lines')} changed, most in ${topFolders}`;
  }
  const tokens = repoTokens(lead.repo, lead.root);
  const repo: RawItem = {
    source: 'git',
    kind: 'repo',
    key: lead.key,
    label,
    text:
      mine.length > 0
        ? `${label}: ${counted(mine.length, 'commit', 'commits')} by you from ${firstDay} to ${lastDay}${agentCount > 0 ? `, ${fmt(agentCount)} of them with an AI agent` : ''}${linesText}.`
        : `${label}: no commits by you in the last 90 days${lastDay ? `, last commit ${lastDay}` : ''}.`,
    weight: mine.length,
    at: last ? new Date(last).toISOString() : undefined,
    facts,
    tokens
  };
  if (Number.isFinite(firstEver)) repo.firstAt = new Date(firstEver).toISOString();
  if (mine.length === 0) return { repo, rhythm: [], commits: [] };

  // Item text never holds a path outside the home folder: such a repo is named from its picked folder.
  const path = lead.key.startsWith('~')
    ? lead.key
    : join(basename(lead.root), relative(lead.root, lead.repo));
  const where: CommitRepo = { label, path, tokens, topFolders: changed > 0 ? topFolders : '' };
  return {
    repo,
    rhythm: rhythmItems(mine, where, lead.key),
    commits: mine.map((c) => ({ ...c, repo: where }))
  };
}

/**
 * Your commits in one repo by hour and by weekday, named after the repo. The hours are split: your
 * own (`git-hours:<path>`) and those made with an AI agent (`git-agent-hours:<path>`), since an
 * agent's commit at 1 AM is not you awake at 1 AM. Each is left out when it has none.
 */
function rhythmItems(mine: OwnCommit[], repo: CommitRepo, key: string): RawItem[] {
  // Monday first, as a week is read; WEEKDAYS counts from Sunday, as Date.getDay does.
  const days: Record<string, number> = {};
  for (const d of [1, 2, 3, 4, 5, 6, 0]) days[WEEKDAYS[d].slice(0, 3)] = 0;
  for (const c of mine) days[WEEKDAYS[new Date(c.at).getDay()].slice(0, 3)]++;
  const peakDay = Object.entries(days).sort((a, b) => b[1] - a[1])[0][0];
  const where = repo.topFolders ? `, most in ${repo.topFolders}` : '';
  const items: RawItem[] = [];
  const own = mine.filter((c) => !c.agent);
  const agent = mine.filter((c) => c.agent);
  if (own.length > 0) {
    const h = hoursOf(own);
    items.push({
      source: 'git',
      kind: 'rhythm',
      key: `git-hours:${key}`,
      label: `Commit hours in ${repo.label}${where}`,
      text: `Your ${counted(own.length, 'commit', 'commits')}${agent.length ? ' made without an AI agent' : ''} ${h.span} peak at ${h.peak}:00.`,
      weight: own.length,
      facts: h.hours,
      tokens: repo.tokens
    });
  }
  if (agent.length > 0) {
    const h = hoursOf(agent);
    items.push({
      source: 'git',
      kind: 'rhythm',
      key: `git-agent-hours:${key}`,
      label: `Commit hours with an AI agent in ${repo.label}${where}`,
      text: `${counted(agent.length, 'commit', 'commits')} made with an AI agent ${h.span} peak at ${h.peak}:00. An agent's hours are not yours.`,
      weight: agent.length,
      facts: h.hours,
      tokens: repo.tokens
    });
  }
  items.push({
    source: 'git',
    kind: 'rhythm',
    key: `git-weekdays:${key}`,
    label: `Commit weekdays in ${repo.label}${where}`,
    text: `Your commits ${spanOf(mine)} peak on ${peakDay}.`,
    weight: mine.length,
    facts: days,
    tokens: repo.tokens
  });
  return items;
}

/** "from <first day> to <last day>" of some commits. */
function spanOf(cs: OwnCommit[]): string {
  const first = cs.reduce((min, c) => Math.min(min, c.at), Infinity);
  const latest = cs.reduce((max, c) => Math.max(max, c.at), 0);
  return `from ${dayOf(first)} to ${dayOf(latest)}`;
}

/** Commits by local hour, h00 to h23, with the busiest hour and the days they span. */
function hoursOf(cs: OwnCommit[]): { hours: Record<string, number>; peak: string; span: string } {
  const hours: Record<string, number> = {};
  for (let h = 0; h < 24; h++) hours[`h${String(h).padStart(2, '0')}`] = 0;
  for (const c of cs) hours[`h${String(new Date(c.at).getHours()).padStart(2, '0')}`]++;
  const peak = Object.entries(hours)
    .sort((a, b) => b[1] - a[1])[0][0]
    .slice(1);
  return { hours, peak, span: spanOf(cs) };
}

interface LineCounts {
  added: number;
  removed: number;
  /** Lines added plus removed, by each file's first path segment. */
  byFolder: Map<string, number>;
}

/**
 * Adds to `lines` the lines your commits in `uncounted` changed, from one more log of one repo.
 * Merges are left out: their lines are already in the commits they join. Why the repo was missed
 * when the log failed, else null.
 */
async function linesChanged(
  git: Git,
  m: RepoRead,
  w: ScanWindow,
  uncounted: Set<string>,
  lines: LineCounts
): Promise<MissedWhy | null> {
  const r = await git([
    '-c',
    'core.quotePath=false',
    ...inRepo(m.repo),
    'log',
    ...OWN_REFS,
    `--since=${new Date(w.sinceMs).toISOString()}`,
    `--before=${new Date(w.untilMs).toISOString()}`,
    '--no-merges',
    ...authorArgs(m.id),
    '--numstat',
    '--format=%x1e%H'
  ]);
  if (!r.ok) return ranMissed(r);
  sumNumstat(r.stdout, uncounted, lines);
  return null;
}

/** A scan's `missed` that names each part once, whichever read of it failed first. */
function namedOnce(missed: ScanContext['missed']): ScanContext['missed'] {
  const named = new Set<string>();
  return (part, why) => {
    if (named.has(part)) return;
    named.add(part);
    missed(part, why);
  };
}

/**
 * Sums `git log --numstat --format=%x1e%H` output into `lines` for each commit in `uncounted`,
 * removing it once summed so another copy's listing counts once. Per commit: its hash line, a
 * blank line, then "added<TAB>removed<TAB>path" per file; a binary file's "-" counts as zero.
 */
function sumNumstat(out: string, uncounted: Set<string>, lines: LineCounts): void {
  for (const commit of out.split('\x1e')) {
    const [hash, ...files] = commit.split('\n');
    if (!uncounted.delete(hash.trim())) continue;
    for (const file of files) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(file);
      if (!m) continue;
      const added = Number(m[1]) || 0;
      const removed = Number(m[2]) || 0;
      lines.added += added;
      lines.removed += removed;
      const folder = folderOf(m[3]);
      lines.byFolder.set(folder, (lines.byFolder.get(folder) ?? 0) + added + removed);
    }
  }
}

/**
 * A numstat path's first segment, on the new side of a rename ("a => b", "src/{a => b}/c").
 * A file at the repo's root is its own folder.
 */
function folderOf(path: string): string {
  const newPath = path
    .replace(/^"|"$/g, '')
    .replace(/\{[^{}]* => ([^{}]*)\}/g, '$1')
    .split(' => ')
    .at(-1);
  return newPath?.split('/').find(Boolean) ?? path;
}

/** Languages and dependency names for the repos with the most of your commits. */
async function repoMakeup(
  repoItems: RawItem[],
  found: { repo: string; root: string }[],
  ctx: ScanContext,
  git: Git
): Promise<RawItem[]> {
  const pathOf = new Map(found.map((f) => [tildePath(f.repo, ctx.home), f.repo]));
  const top = repoItems.filter((i) => i.kind === 'repo' && i.weight > 0).slice(0, TOP_REPOS);
  const items: RawItem[] = [];
  let manifestsOnline = 0;
  let manifestsUnchecked = 0;
  const languages = new Map<string, { files: number; repos: number }>();
  await mapLimit(top, 4, async (r) => {
    const repo = pathOf.get(r.key);
    if (!repo) return;
    const ls = await git(['-C', repo, 'ls-files', '-z'], 30_000);
    if (!ls.ok) return;
    const files = ls.stdout.split('\0').filter(Boolean);
    const langs = languageCounts(files);
    const names = Object.keys(langs);
    if (names.length > 0) {
      for (const [lang, n] of Object.entries(langs)) {
        const v = languages.get(lang) ?? { files: 0, repos: 0 };
        v.files += n;
        v.repos++;
        languages.set(lang, v);
      }
      const top3 = names.slice(0, 3).map((l) => `${l} (${fmt(langs[l])} files)`);
      items.push({
        source: 'git',
        kind: 'repo-languages',
        key: r.key,
        label: r.label,
        text: `${r.label} is written mostly in ${top3.join(', ')}.`,
        weight: r.weight,
        facts: langs,
        tokens: [...(r.tokens ?? []), ...names.slice(0, 3).map((l) => l.toLowerCase())]
      });
    }
    const { deps, skipped, checkFailed } = await repoDependencies(repo, manifestPaths(files));
    if (checkFailed) manifestsUnchecked += skipped;
    else manifestsOnline += skipped;
    if (deps.length > 0) {
      const shown = deps.slice(0, 40);
      items.push({
        source: 'git',
        kind: 'repo-deps',
        key: r.key,
        label: r.label,
        text: `${r.label} uses ${fmt(deps.length)} libraries, including ${shown.slice(0, 12).join(', ')}.`,
        weight: deps.length,
        facts: { count: deps.length, names: shown.join(', ') },
        tokens: [
          ...(r.tokens ?? []),
          ...new Set(
            shown
              .map((d) => d.replace(/^@[^/]+\//, '').toLowerCase())
              .filter((d) => /^[a-z][a-z0-9-]{2,}$/.test(d))
          )
        ]
      });
    }
  });
  if (manifestsOnline > 0) ctx.log(cloudNotRead('manifests', manifestsOnline));
  if (manifestsUnchecked > 0)
    ctx.log(cloudNotRead('manifests', manifestsUnchecked, { checkFailed: true }));
  for (const [lang, v] of [...languages].sort((a, b) => b[1].files - a[1].files)) {
    items.push({
      source: 'git',
      kind: 'language',
      key: lang,
      label: lang,
      text: `Writes ${lang}: ${fmt(v.files)} files across ${fmt(v.repos)} of your busiest repos.`,
      weight: v.files,
      facts: { files: v.files, repos: v.repos },
      tokens: [lang.toLowerCase()]
    });
  }
  return items;
}
