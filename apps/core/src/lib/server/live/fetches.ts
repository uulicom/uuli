// Package downloads in a work session: a few package commands may reach their registry from the
// box, with the user's click on "Allow downloads", for that session only. Each runs as its own words, never through a shell, with package
// scripts and builds off, and reaches only its registry's hosts through Uuli's proxy; git reaches
// only the repo's own remotes or a link the user typed. Every other command stays on localhost.
// Writes stay in the folder, plus the managers' own cache folders. `git push` is never one of them.
// docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md,
// docs/decisions/2026-12-10_the-box-opens-only-what-a-run-needs.md
import type { AccessChoice } from '@uuli/contract';
import { run } from '@uuli/platform';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import type { Fetching } from './box.ts';
import { dependencyCommands } from '../../chats/development.ts';
import {
  activeWorkerGrant,
  autoWorktree,
  workerCommandSignal,
  workerMode
} from './worker-grants.ts';
import { installsOn } from './installs.ts';
import { recheckSession, setFetchesFine, type Session } from './session.ts';
import { memory } from '@uuli/memory';
import { record } from '../diagnostics.ts';
import { askLocal, openPermitCall, closePermitCall } from '../ai/permits.ts';

/** Where a fetch goes, for the ledger: its registry or, for git, the remote. */
export type Registry = 'npm' | 'pypi' | 'crates.io' | 'proxy.golang.org' | 'git';

/** A command that fetches packages: where to, what it names, and how it runs. */
export interface Fetch {
  registry: Registry;
  /** Packages named in the command; an install from a lock or list file names none. */
  names: string[];
  /** 'packages', or for git 'git' (fetch, pull) or 'clone'. */
  kind: Fetching['kind'];
  /** The command as it runs: its words, with scripts off where the manager takes a flag. */
  argv: string[];
  /** The registry hosts it may reach (`host:port`); for git, worked out from the repo. */
  hosts: string[];
  /** For git: the links it names, and the remote it names, if any. */
  urls: string[];
  remote: string | null;
}

/** One plain word of a command: no shell signs, quotes, globs, redirects or encoded bytes. */
const WORD = /^[A-Za-z0-9@+=:,./_^~-]+$/;
/** Flags that point a manager at another registry or config, run a program, or turn scripts on. */
const STEER =
  /^--?(registry|userconfig|globalconfig|prefix|global|g|location|index-url|extra-index-url|i|index|default-index|find-links|f|config|c|upload-pack|u|receive-pack|exec|template|separate-git-dir|ignore-scripts|foreground-scripts|unsafe-perm|trust|allow-build|enable-scripts|script-shell|node-options)(=|$)/;

const flag = (w: string) => w.startsWith('-');

/** The packages a command names: its words that are not flags. */
const named = (rest: string[]) => rest.filter((w) => !flag(w));

/** Whether `rest` holds only words and flags that keep the registry as it is. */
const plain = (rest: string[]) =>
  rest.every((w) => !STEER.test(w) && !w.includes('://') && !/^(git\+|file:|link:)/.test(w));

/**
 * Git's flags for a download, each written exactly as here. Git also takes a value stuck to a short
 * flag (`-ccore.hooksPath=x`) and any unique start of a long one (`--te=x` for `--template`), so a
 * list of flags to refuse never ends: a flag that is not listed here is refused. None of these
 * names a program, a config key, a template or another folder for the repo.
 */
const GIT_FETCH_FLAGS = [
  '--all',
  '--prune',
  '-p',
  '--prune-tags',
  '--tags',
  '-t',
  '--no-tags',
  '--force',
  '--unshallow',
  '--update-shallow',
  '--dry-run',
  '--atomic',
  '--no-recurse-submodules',
  '--quiet',
  '-q',
  '--verbose',
  '-v',
  '--progress'
];
type GitFetch = 'fetch' | 'pull' | 'clone';
const GIT_FLAGS: Record<GitFetch, Set<string>> = {
  fetch: new Set(GIT_FETCH_FLAGS),
  pull: new Set([
    ...GIT_FETCH_FLAGS,
    '--ff-only',
    '--ff',
    '--no-ff',
    '--rebase',
    '-r',
    '--no-rebase',
    '--autostash',
    '--no-autostash',
    '--squash',
    '--no-commit',
    '--no-edit',
    '--stat',
    '--no-stat',
    '--allow-unrelated-histories'
  ]),
  clone: new Set([
    '--single-branch',
    '--no-single-branch',
    '--no-tags',
    '--no-checkout',
    '-n',
    '--sparse',
    '--branch',
    '-b',
    '--quiet',
    '-q',
    '--verbose',
    '-v',
    '--progress'
  ])
};
/** Git's flags that carry a value, as `--depth=1`, with the only values each may carry. */
const GIT_VALUED: Record<GitFetch, RegExp> = {
  fetch: /^--(depth|deepen|jobs)=\d{1,9}$|^--filter=(blob:none|tree:0)$/,
  pull: /^--(depth|deepen|jobs)=\d{1,9}$/,
  clone: /^--(depth|jobs)=\d{1,9}$|^--filter=(blob:none|tree:0)$|^--branch=[A-Za-z0-9._/-]+$/
};
/** Before git's own words: no hook runs in a download, whatever the repo's config or folder holds. */
const GIT_HOOKS_OFF = ['-c', 'core.hooksPath=/dev/null'];

const at443 = (hosts: string[]) => hosts.map((h) => `${h}:443`);

/** Each registry's hosts, on https. */
export const REGISTRY_HOSTS: Record<Exclude<Registry, 'git'>, string[]> = {
  npm: at443(['registry.npmjs.org']),
  pypi: at443(['pypi.org', 'files.pythonhosted.org']),
  'crates.io': at443(['index.crates.io', 'static.crates.io', 'crates.io']),
  'proxy.golang.org': at443(['proxy.golang.org', 'sum.golang.org'])
};
/** Yarn's own registry mirror and its releases, beside npm's. */
const YARN_HOSTS = at443(['registry.yarnpkg.com', 'repo.yarnpkg.com']);

/**
 * The fetch a command is, or null. Only these, each as one plain command: npm, pnpm, yarn or bun
 * install, ci or add (scripts off); pip install -r with a virtual environment's own pip in the
 * folder, or uv sync (wheels only, nothing built); cargo fetch; go mod download; git fetch, pull or
 * clone (https only, its listed flags only, hooks off). Anything else, a second command (`;`, `&&`, a pipe) or a shell sign, is not
 * a fetch and stays on localhost. `cargo build` is not one: a build script would run with the
 * internet. `cargo fetch` first, then a build offline.
 */
export function fetchOf(command: string): Fetch | null {
  const words = command.trim().split(/\s+/);
  if (!words.length || !words.every((w) => WORD.test(w))) return null;
  const [tool, sub, ...given] = words;
  // A scripts-off flag the AI wrote itself is the one Uuli adds anyway.
  const rest = given.filter((w) => w !== '--ignore-scripts');
  const pkg = (registry: Exclude<Registry, 'git'>, names: string[], argv = words): Fetch => ({
    registry,
    names,
    kind: 'packages',
    argv,
    hosts: REGISTRY_HOSTS[registry],
    urls: [],
    remote: null
  });
  const noScripts = () => [tool, sub, ...rest, '--ignore-scripts'];
  if (tool === 'npm' && ['install', 'i', 'ci', 'add'].includes(sub))
    return plain(rest) ? pkg('npm', named(rest), noScripts()) : null;
  if (tool === 'pnpm' && ['install', 'i', 'add'].includes(sub))
    return plain(rest) ? pkg('npm', named(rest), noScripts()) : null;
  if (tool === 'bun' && ['install', 'i', 'add'].includes(sub))
    return plain(rest) ? pkg('npm', named(rest), noScripts()) : null;
  // Yarn 2 and later take no scripts flag; the box's environment turns scripts off for each.
  if (tool === 'yarn' && (sub === undefined || sub === 'install' || sub === 'add')) {
    if (!plain(rest) || given.length !== rest.length) return null;
    const f = pkg('npm', sub === 'add' ? named(rest) : []);
    return { ...f, hosts: [...f.hosts, ...YARN_HOSTS] };
  }
  if (tool === 'uv' && sub === 'sync') return plain(rest) ? pkg('pypi', []) : null;
  if (tool === 'cargo' && sub === 'fetch') return plain(rest) ? pkg('crates.io', []) : null;
  if (tool === 'go' && sub === 'mod' && rest[0] === 'download' && plain(rest))
    return pkg('proxy.golang.org', []);
  // A virtual environment's own pip, inside the folder: `.venv/bin/pip install -r requirements.txt`.
  const venvPip = /^(?!\/)(?!.*\.\.)[\w.-]+(\/[\w.-]+)*\/bin\/pip3?$/.test(tool);
  const venvPython = /^(?!\/)(?!.*\.\.)[\w.-]+(\/[\w.-]+)*\/bin\/python3?$/.test(tool);
  const pipArgs = venvPip ? [sub, ...rest] : venvPython && sub === '-m' ? rest : null;
  if (pipArgs) {
    const [m, install, r, list, ...more] = venvPython ? pipArgs : [null, ...pipArgs];
    if ((!venvPython || m === 'pip') && install === 'install' && r === '-r' && list && !more.length)
      return WORD.test(list) && !list.startsWith('/') && !list.includes('..')
        ? pkg('pypi', [])
        : null;
    return null;
  }
  if (tool === 'git' && (sub === 'fetch' || sub === 'pull' || sub === 'clone')) {
    const urls = rest.filter((w) => w.includes('://'));
    const others = rest.filter((w) => !urls.includes(w));
    if (!plain(others)) return null;
    // Only git's listed flags, each written exactly: no short flag with a value stuck to it, no
    // shortened long flag, no `--`.
    const flags = GIT_FLAGS[sub];
    const valued = GIT_VALUED[sub];
    if (others.some((w) => flag(w) && !flags.has(w) && !valued.test(w))) return null;
    if (urls.some((w) => !/^https:\/\/[\w.-]+(:\d+)?\//.test(w))) return null;
    if (rest.some((w) => /^(ext|file|ssh|fd)::?/.test(w))) return null;
    if (sub === 'clone' && urls.length !== 1) return null;
    const bare = named(rest).filter((w) => !urls.includes(w));
    return {
      registry: 'git',
      names: [],
      kind: sub === 'clone' ? 'clone' : 'git',
      argv: [tool, ...GIT_HOOKS_OFF, sub, ...rest],
      hosts: [],
      urls,
      remote: sub === 'clone' || urls.length ? null : (bare[0] ?? null)
    };
  }
  return null;
}

/** A link as git compares it: lower-case host, no login, no trailing slash or `.git`. */
export function sameLink(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    return `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '').replace(/\.git$/, '')}`;
  } catch {
    return null;
  }
}

/** A link's `host:port` for the proxy, or null when it is not https. */
export function hostPort(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? `${u.hostname.toLowerCase()}:${u.port || 443}` : null;
  } catch {
    return null;
  }
}

/** The repo's remotes as its own git config names them: name to link. */
export async function remotesOf(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const r = await run('git', ['-C', folder, 'config', '--get-regexp', '^remote\\..*\\.url$'], {
    timeoutMs: 5_000,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '' }
  });
  for (const line of r.stdout.split('\n')) {
    const m = /^remote\.(.+)\.url\s+(\S+)$/.exec(line.trim());
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

/** The links in the user's own typed words, as git compares them. */
const typedLinks = (typed: string) =>
  new Set(
    (typed.match(/https:\/\/[^\s"'<>)]+/g) ?? [])
      .map((u) => sameLink(u.replace(/[.,;:!?]+$/, '')))
      .filter((u): u is string => !!u)
  );

/**
 * The hosts a git download may reach, or Uuli's words for why it may not run: a link must be one
 * of the repo's remotes or one the user typed in this chat; a remote's name must be the repo's own.
 */
export async function gitHosts(
  f: Fetch,
  folder: string,
  typed = ''
): Promise<string[] | { refused: string }> {
  const remotes = await remotesOf(folder);
  const known = new Set([...remotes.values()].map(sameLink).filter(Boolean));
  const theirs = typedLinks(typed);
  if (f.urls.length) {
    const stranger = f.urls.find((u) => {
      const s = sameLink(u);
      return !s || (!known.has(s) && !theirs.has(s));
    });
    if (stranger)
      return {
        refused:
          "Uuli ran nothing: git downloads only from this repo's own remotes or a link the user typed in this chat. Ask the user for the link, in one sentence."
      };
    return [...new Set(f.urls.map(hostPort).filter((h): h is string => !!h))];
  }
  if (f.remote && !remotes.has(f.remote))
    return {
      refused: `Uuli ran nothing: "${f.remote}" is not one of this repo's remotes (${[...remotes.keys()].join(', ') || 'it has none'}).`
    };
  const asked = f.remote ? [f.remote] : [...remotes.keys()];
  const hosts = asked.map((r) => hostPort(remotes.get(r) ?? '')).filter((h): h is string => !!h);
  if (!hosts.length)
    return {
      refused:
        'Uuli ran nothing: this repo has no https remote, and the box never uses ssh. The user can fetch it in Terminal.'
    };
  return [...new Set(hosts)];
}

/** The first part of a longer command (`a; b`, `a && b`, a pipe) that is a download, or null. */
export function fetchInside(command: string): string | null {
  const parts = command.split(/\s*(?:;|&&|\|\||\||\n)\s*/).map((p) => p.trim());
  if (parts.length < 2) return null;
  return parts.find((p) => p && fetchOf(p)) ?? null;
}

export const ONE_AT_A_TIME = (part: string): string =>
  `Uuli ran nothing: a package download reaches the internet only as one plain command on its own. Run "${part}" by itself first, then the rest.`;

/** Where a fetch's ledger row says it went; git's row is `git:` and the remote's host. */
export const FETCH_TO: Record<Exclude<Registry, 'git'>, string> = {
  npm: 'npm',
  pypi: 'pypi',
  'crates.io': 'crates.io',
  'proxy.golang.org': 'proxy.golang.org'
};

export const FETCH_WAITS =
  'No download ran. Package downloads require approval in Session details. Do not claim an approval card is visible.';

export const FETCHES_OFF =
  '"Let Uuli install tools when you say yes" is off in Settings, so commands in a work session never reach the internet. Uuli ran nothing; tell the user.';

/**
 * How a work session's command may run: `net` false (localhost only, as every command), or the
 * download as the box runs it (its words, its hosts), written in the ledger first; or Uuli's words
 * for why it did not run. The ledger row names the registry or git host and how many packages,
 * never a file's text. `typed`: the user's own words this turn, for a link they gave.
 */
export async function fetchGate(
  command: string,
  session: Pick<Session, 'fetchesFine' | 'folder'>,
  access: Pick<AccessChoice, 'liveInstalls'> | null,
  typed = ''
): Promise<{ net: false | Fetching } | { refused: string }> {
  const f = fetchOf(command);
  if (!f) {
    // A download inside a longer command would only wait for a network it never gets.
    const inside = fetchInside(command);
    return inside && installsOn(access) ? { refused: ONE_AT_A_TIME(inside) } : { net: false };
  }
  if (!installsOn(access)) return { refused: FETCHES_OFF };
  if (!session.fetchesFine) return { refused: FETCH_WAITS };
  return recordDownload(f, session.folder, typed);
}

async function recordDownload(
  f: Fetch,
  folder: string,
  typed: string
): Promise<{ net: Fetching } | { refused: string }> {
  let hosts = f.hosts;
  if (f.registry === 'git') {
    const g = await gitHosts(f, folder, typed);
    if (!Array.isArray(g)) return g;
    hosts = g;
  }
  const gate = await openGate('fetch');
  const r = await recorded(
    {
      gate,
      to:
        f.registry === 'git'
          ? `git:${hosts.map((h) => h.replace(/:443$/, '')).join(',')}`
          : FETCH_TO[f.registry],
      profile: null,
      model: null,
      tools: false,
      bytes: Buffer.byteLength(f.names.join(' ')),
      pieces: f.names.length || null
    },
    async () => ({ ok: true, tokens: null })
  );
  if (r.ledgerId === null)
    return {
      refused: 'Uuli could not write the record of this download first, so it ran nothing.'
    };
  return { net: { kind: f.kind, hosts, argv: f.argv } };
}

const DECLINED =
  'No download ran. The request was declined, expired or the work session changed. Do not retry it.';

// Pause the original command. A grant belongs only to the session shown on the card.
export async function approveDownloads(
  chat: string,
  session: Session,
  command: string,
  signal: AbortSignal,
  expired?: () => void
) {
  return reviewDownload(chat, session, command, signal, expired);
}

async function reviewDownload(
  chat: string,
  session: Session,
  command: string,
  signal: AbortSignal,
  expired?: () => void,
  setup?: AbortSignal
) {
  const mem = await memory();
  const current = () => {
    const s = recheckSession(chat, session);
    return (
      !signal.aborted &&
      s?.id === session.id &&
      (setup ? workerCommandSignal(s, command) === setup : s.commandsFine === true)
    );
  };
  const access = await mem.getSetting<AccessChoice>('access');
  if (
    !current() ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    !fetchOf(command)
  )
    return false;
  const enable = !installsOn(access);
  const covered = new AbortController();
  const enabled = () => !setup && current() && !!recheckSession(chat, session)?.fetchesFine;
  const check = () => {
    if (enabled()) covered.abort();
  };
  const { onSessionChange } = await import('./session-events.ts');
  const unsubscribe = onSessionChange(check);
  check();
  let outcome: 'allowed' | 'declined' | 'unavailable' = 'unavailable';
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    const yes = await askLocal(
      call,
      {
        downloads: true,
        enable,
        ...(setup ? { workerSetup: true as const } : {}),
        title: setup
          ? 'Install this team’s dependencies once?'
          : 'Allow package downloads for this session?',
        detail: session.shown
      },
      { Command: command },
      AbortSignal.any([signal, covered.signal])
    );
    if (covered.signal.aborted) {
      const latest = await mem.getSetting<AccessChoice>('access');
      if (
        !enabled() ||
        !latest?.liveReads ||
        !latest.liveWrites ||
        latest.privateMode ||
        !installsOn(latest)
      )
        return false;
      outcome = 'allowed';
      return true;
    }
    if (!yes) {
      if (yes === null && !signal.aborted) expired?.();
      outcome = 'declined';
      return false;
    }
    if (!current()) return false;
    const latest = await mem.getSetting<AccessChoice>('access');
    if (!current() || !latest?.liveWrites || !latest.liveReads || latest.privateMode) return false;
    if (!installsOn(latest)) {
      if (!enable) return false;
      await mem.mergeSetting('access', { liveInstalls: true });
    }
    if (!current() || (!setup && !setFetchesFine(chat, true))) return false;
    outcome = 'allowed';
    return true;
  } finally {
    unsubscribe();
    record('chat.packagePermission', { outcome });
    closePermitCall(call);
  }
}

// Identify the registry for a project install. Everything else still runs
// offline. The sandbox permits only the proxy, including for lifecycle scripts.
export async function projectInstall(session: Session, command: string) {
  const words = command.trim().split(/\s+/);
  const [bin, sub, ...rest] = words;
  const tool = bin
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.(exe|cmd)$/, '');
  let registry: Exclude<Registry, 'git'>;
  if (
    tool &&
    ['npm', 'pnpm', 'bun', 'yarn'].includes(tool) &&
    (['i', 'install', 'add', 'ci', 'rebuild'].includes(sub) || (tool === 'yarn' && !sub))
  )
    registry = 'npm';
  else if (tool === 'cargo' && ['build', 'fetch', 'test', 'check', 'run', 'add'].includes(sub))
    registry = 'crates.io';
  else if (
    (/^pip3?$/.test(tool ?? '') && sub === 'install') ||
    (/^python3?$/.test(tool ?? '') && sub === '-m' && rest[0] === 'pip' && rest[1] === 'install') ||
    (tool === 'uv' && ['sync', 'pip', 'add', 'run', 'lock'].includes(sub))
  )
    registry = 'pypi';
  else return;
  const scope = autoWorktree(session);
  if (!scope || scope.allowPackageInstalls === undefined) return;
  if (!scope.allowPackageInstalls) {
    if (tool === 'cargo' && ['build', 'test', 'check', 'run'].includes(sub)) return;
    return { refused: 'Package installs are off for this run.' };
  }
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    autoWorktree(session) !== scope
  )
    return { refused: DECLINED };
  const hosts = [...REGISTRY_HOSTS[registry], ...(tool === 'yarn' ? YARN_HOSTS : [])];
  const result = await recordDownload(
    {
      kind: 'packages',
      registry,
      names: named(rest),
      hosts,
      argv: ['/bin/bash', '-c', command],
      urls: [],
      remote: null
    },
    session.folder,
    ''
  );
  if ('refused' in result) return result;
  record('chat.packagePermission', { outcome: 'allowed' });
  return result;
}

// Approval covers one root dependency install per Auto grant, never session downloads.
// Older approvals and disabled install requests still need a separate decision.
const requested = new WeakSet<AbortSignal>();
export async function workerSetup(
  session: Session,
  command: string,
  signal: AbortSignal,
  interactive = false
) {
  const f = fetchOf(command);
  const grant = workerCommandSignal(session, command);
  if (
    process.platform !== 'darwin' ||
    workerMode(session) !== 'auto' ||
    !grant ||
    !dependencyCommands.some((c) => c === command) ||
    f?.kind !== 'packages'
  )
    return {
      refused:
        'No download ran. An Auto worker can only install project dependencies at the checkout root. No approval card was shown.'
    };
  if (requested.has(grant))
    return {
      refused:
        'Setup was already requested for this step. Check the result. Do not repeat it or start another worker.'
    };
  requested.add(grant);
  const stop = AbortSignal.any([signal, grant]);
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const current = recheckSession(session.chat, session);
  if (
    stop.aborted ||
    current?.id !== session.id ||
    workerCommandSignal(current, command) !== grant ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode
  )
    return { refused: 'The team step or access changed. No download ran.' };
  if (installsOn(access) && activeWorkerGrant(current)?.permissions.envelope?.allowDependencySetup)
    record('chat.packagePermission', { outcome: 'allowed' });
  else if (
    !interactive ||
    !(await reviewDownload(session.chat, session, command, stop, undefined, grant))
  )
    return {
      refused:
        'The team dependency install was not approved or the step ended. No download ran. Stop and report this to the parent. Do not retry.'
    };
  const result = await recordDownload(f, session.folder, '');
  if ('refused' in result) return result;
  if (stop.aborted) return { refused: 'The team step ended before setup. No download ran.' };
  return { net: result.net, grant };
}

export async function commandNet(
  chat: string,
  session: Session,
  command: string,
  access: Pick<AccessChoice, 'liveInstalls'> | null,
  typed = '',
  request?: () => Promise<boolean>
) {
  const latest = recheckSession(chat, session);
  if (latest?.id !== session.id) return { refused: DECLINED };
  if (!request || !fetchOf(command)) return fetchGate(command, latest, access, typed);
  const mem = await memory();
  let flags = await mem.getSetting<AccessChoice>('access');
  if (!installsOn(flags) || !latest.fetchesFine) {
    if (!(await request())) return { refused: DECLINED };
    flags = await mem.getSetting<AccessChoice>('access');
  }
  const now = recheckSession(chat, session);
  if (
    now?.id !== session.id ||
    !now.commandsFine ||
    !now.fetchesFine ||
    !flags?.liveWrites ||
    !flags.liveReads ||
    flags.privateMode
  )
    return { refused: DECLINED };
  return fetchGate(command, now, flags, typed);
}
