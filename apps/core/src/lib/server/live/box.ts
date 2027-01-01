import { desktopBoxAvailable, runDesktopBox, snapshotProject } from './desktop-box.ts';
import { previewProcess } from './preview-process.ts';
import { captureSize } from '../credential-output.ts';
// The box a work session's checks and commands run in: macOS's sandbox-exec with a profile made
// for the one folder. Writes only in the folder (never a .git, an AI app's folder, an editor's
// tasks, git hooks or, but in a download, a package.json, at any depth) and a temp folder of the
// run's own. Network: localhost by default. A reviewed preview service may connect out,
// and never a port something else on this Mac already listens on, unless it works in the folder.
// Reads: the Mac as a chat's read_file sees it, plus the tools a build needs; never the login's
// dot-folders, keys, logins, `~/Library` or Uuli's data. Programs: only from the system's, the
// developer tools', the PATH's and the folder's own places. Nothing that opens, brings forward or
// plays anything (hard rule 4), writes preferences through cfprefsd, asks Spotlight, or signals a
// process outside the box. A clean environment, Stop for the whole process group,
// and a cap on what is kept of the output. Work session commands stay boxed: off the Mac, or when
// the box cannot start, nothing runs. A package download the user allowed (`fetches.ts`) runs as
// its own words, scripts off, and reaches only its registry's hosts, through Uuli's proxy
// (`proxy.ts`). docs/decisions/2026-12-07_uuli-writes-on-the-mac.md,
// docs/decisions/2026-12-10_the-box-opens-only-what-a-run-needs.md
import { commandStatus, filteredOutput } from './cli-output.ts';
import { previewAdvice, previewEvidence } from './preview-issues.ts';
import { appVariable } from '../../chats/development.ts';
import { packageProblem } from './package-failure.ts';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  watch
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve, relative } from 'node:path';
import { uuliHome } from '@uuli/memory';
import type { PreviewPortClaim } from './preview-ports.ts';
import { logsDir, runGrouped, unavailable } from '@uuli/platform';
import { isScratchCopy } from '../homes.ts';
import { boxRunning } from './guard.ts';
import { closedPorts } from './ports.ts';
import { openDoor, type Door } from './proxy.ts';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
/** What is kept of the output: the last lines and characters, after the run. */
export const OUT_LINES = 200;
export const OUT_CHARS = 12_000;
/** What is held while it runs: the tail of this many bytes. */
const HOLD_BYTES = 256 * 1024;

/**
 * Under the login's home, the tool folders a build reads and runs from: version managers,
 * toolchains and package caches. Every other dot-folder stays shut, as for read_file.
 */
export const TOOL_DIRS = [
  '.nvm',
  '.volta',
  '.fnm',
  '.asdf',
  '.pyenv',
  '.rbenv',
  '.rustup',
  '.cargo',
  '.bun',
  '.deno',
  '.npm',
  '.node-gyp',
  '.yarn/berry',
  '.cache/node',
  '.cache/pnpm',
  '.cache/uv',
  '.cache/pip',
  '.cache/yarn',
  '.cache/go-build',
  '.cache/puppeteer',
  '.cache/pre-commit',
  '.local/bin',
  '.local/share/uv',
  '.local/share/pnpm',
  '.local/pipx',
  '.gradle/caches',
  '.gradle/wrapper',
  '.m2/repository',
  '.swiftpm',
  '.gitconfig',
  '.config/git',
  '.gitignore_global',
  '.CFUserTextEncoding',
  'go',
  'Library/pnpm',
  'Library/Developer',
  'Library/Caches/go-build',
  'Library/Caches/pip',
  'Library/Caches/pypoetry',
  'Library/Caches/Yarn',
  'Library/Caches/pnpm',
  'Library/Caches/uv',
  'Library/Caches/node-gyp',
  'Library/Caches/typescript',
  'Library/Caches/ms-playwright',
  'Library/Caches/Cypress',
  'Library/Caches/electron',
  'Library/Caches/deno',
  'Library/Caches/org.swift.swiftpm',
  'Library/Caches/Mozilla.sccache'
];

/**
 * Keys, logins and AI apps' own data under the login. Read is refused even where a tool folder
 * above opens its parent.
 */
const SECRET_DIRS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.config/gh',
  '.config/gcloud',
  '.config/git/credentials',
  '.azure',
  '.kube',
  '.docker',
  '.claude',
  '.claude.json',
  '.codex',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.password-store',
  '.1password',
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.gradle/gradle.properties',
  '.m2/settings.xml',
  '.gem/credentials',
  '.yarnrc',
  '.yarnrc.yml',
  '.bunfig.toml',
  '.vault-token',
  '.zsh_history',
  '.bash_history',
  // Shell start files often export keys; a boxed bash -c never reads them itself.
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.bashrc',
  '.bash_profile',
  '.profile',
  '.config/op',
  '.config/hub',
  '.config/configstore',
  '.config/github-copilot'
];

/** Names inside the folder no run may write, at any depth: each runs or steers something later. */
const NEVER_WRITE = [
  '.git',
  '.claude',
  '.cursor',
  '.codex',
  '.windsurf',
  '.gemini',
  '.vscode',
  '.husky',
  '.githooks',
  '.envrc'
];

/** Where a run may start programs from, besides the folder, its temp folder, PATH and tools. */
const RUN_FROM = [
  '/bin',
  '/sbin',
  '/usr/bin',
  '/usr/sbin',
  '/usr/libexec',
  '/usr/local',
  '/opt',
  '/nix',
  '/Library/Developer',
  '/Library/Frameworks',
  '/Library/Apple/usr'
];

/**
 * Programs a boxed run may never start: each opens, brings forward, plays, reaches outside, writes
 * the user's settings, schedules something for later, or asks Spotlight about files it may not read.
 */
const NEVER_RUN = [
  '/usr/bin/open',
  '/usr/bin/osascript',
  '/usr/bin/osacompile',
  '/usr/bin/automator',
  '/usr/bin/shortcuts',
  '/usr/bin/afplay',
  '/usr/bin/launchctl',
  '/bin/launchctl',
  '/usr/bin/lsappinfo',
  '/usr/bin/pbcopy',
  '/usr/bin/pbpaste',
  '/usr/sbin/screencapture',
  '/usr/bin/screencapture',
  '/usr/bin/security',
  '/usr/bin/sudo',
  '/usr/bin/ssh',
  '/usr/bin/scp',
  '/usr/bin/sftp',
  '/usr/bin/defaults',
  '/usr/bin/tccutil',
  '/usr/bin/crontab',
  '/usr/bin/at',
  '/usr/bin/batch',
  '/usr/bin/mdfind',
  '/usr/bin/mdls',
  '/usr/bin/mdutil',
  '/usr/bin/mdimport'
];

/**
 * The system services that open apps, send Apple events, draw windows, play sound, write
 * preferences for the caller (cfprefsd writes past the box's own file rules) or search Spotlight.
 */
const NEVER_ASK = [
  'com.apple.coreservices.launchservicesd',
  'com.apple.coreservices.appleevents',
  'com.apple.windowserver.active',
  'com.apple.audio.coreaudiod',
  'com.apple.audio.audiohald',
  'com.apple.pasteboard.1',
  'com.apple.dock.server',
  'com.apple.SecurityServer',
  'com.apple.securityd.xpc',
  'com.apple.cfprefsd.agent',
  'com.apple.cfprefsd.daemon',
  'com.apple.metadata.mds',
  'com.apple.metadata.mds.legacy'
];

const q = (s: string) => JSON.stringify(s);

/** A regex that matches `s` as written. */
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The package managers' own cache folders under the login's home, which a download may write:
 * npm, pnpm, yarn, bun, pip, uv, cargo and go.
 */
export const FETCH_CACHES = [
  '.npm',
  '.cache/node',
  '.cache/pnpm',
  '.cache/uv',
  '.cache/pip',
  '.cache/yarn',
  '.yarn/berry',
  '.bun/install/cache',
  '.cargo/registry',
  '.cargo/git',
  'go/pkg/mod',
  'Library/Caches/pip',
  'Library/Caches/pnpm',
  'Library/Caches/Yarn',
  'Library/Caches/uv',
  'Library/pnpm'
];

/**
 * A package download the user allowed, as `fetches.ts` made it: what it may write, the only hosts
 * it may reach (`host:port`), and the command as it runs, its own words, never through a shell.
 * 'packages' writes the managers' caches; 'git' also the repo's .git (never its config, hooks or
 * info); 'clone' also a new repo's .git inside the folder.
 */
export interface Fetching {
  prepareCache?: (folder: string) => Promise<void>;
  kind: 'packages' | 'git' | 'clone';
  hosts: string[];
  argv: string[];
}

/** What a run may reach besides localhost: nothing, or one download's hosts. */
export type Net = false | Fetching;

// Match only literal identity queries. Never let an agent pass arbitrary arguments as a check.
export function identityQuery(args: string[]) {
  return (
    args.every((a) => /^[a-z-]+$/.test(a)) &&
    /^(?:(?:auth )?whoami|auth status|account show|identity show)(?: --json)?$/.test(args.join(' '))
  );
}

// After launch the temporary tree is untrusted. Apply edits inside the same sandbox
// as the preview so a replaced link can never redirect a host write.
function followWorkerEdits(folder: string, dest: string, sandbox: string[], signal: AbortSignal) {
  const stop = new AbortController();
  const done = AbortSignal.any([signal, stop.signal]);
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  async function refreshPreviewSource() {
    while (dirty && !done.aborted) {
      dirty = false;
      // Never refresh a replaced directory. The sandbox still enforces the
      // write boundary if the preview changes it between this check and rsync.
      if (!isAbsolute(dest) || realpathSync(dest) !== dest) {
        stop.abort();
        return;
      }
      const result = await runGrouped(
        SANDBOX_EXEC,
        [
          ...sandbox,
          '/usr/bin/rsync',
          '-rc',
          '--delete',
          '--exclude=.*',
          '--exclude=node_modules',
          '--exclude=id_*',
          '--exclude=*.key',
          '--exclude=*.pem',
          '--exclude=*.p12',
          '--exclude=*.pfx',
          '--exclude=*.kdbx',
          '--exclude=*.jks',
          '--exclude=*.keystore',
          '--exclude=*.keychain*',
          '--exclude=*.gpg',
          '--exclude=*.asc',
          '--',
          './',
          dest
        ],
        { cwd: folder, env: { PATH: '/usr/bin:/bin' }, ms: 15000, signal: done, keep: 0 }
      );
      if (result.code !== 0 && !done.aborted) stop.abort();
    }
  }
  const watcher = watch(folder, { recursive: true, signal: done }, (_, file) => {
    if (file?.split('/').some((n) => n.startsWith('.') || n === 'node_modules')) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      dirty = true;
      pending ??= refreshPreviewSource()
        .catch(() => stop.abort())
        .finally(() => {
          pending = undefined;
        });
    }, 60);
  });
  watcher.on('error', () => stop.abort());
  return {
    signal: done,
    close: async () => {
      clearTimeout(timer);
      stop.abort();
      await pending;
    }
  };
}

// Keep simple inspections in the real tree. A throwaway build copy has no Git
// metadata. This only selects a working directory, both use the same sandbox.
function inspectCheckout(argv: string[]) {
  const line = argv[0] === '/bin/bash' && argv[1] === '-c' ? argv[2] : argv.join(' ');
  return (
    !!line &&
    !/[;&|\n`$<>]/.test(line) &&
    /^\s*(?:\/usr\/bin\/|\/bin\/)?(?:git|pwd|ls|cat|head|tail|rg|grep|wc|stat|which)(?:\s|$)/.test(
      line
    )
  );
}

// Add local packages last, after built-in tools. Do not extend the sandbox's allowed paths.
function commandPath(path: string, folder: string, cwd: string) {
  const dirs = new Set<string>();
  for (
    let dir = real(cwd);
    dir === folder || dir.startsWith(folder + '/');
    dir = resolve(dir, '..')
  ) {
    const bin = join(dir, 'node_modules', '.bin');
    try {
      if (!bin.includes(':') && realpathSync(bin) === bin) dirs.add(bin);
    } catch {
      // The workspace has no installed executables here.
    }
    if (dir === folder) break;
  }
  return [path, ...dirs].join(':');
}

/** What a profile is made for beyond the folder. Every path comes in as a parameter. */
export interface ProfileOptions {
  /** A download's kind: the caches, and for git the repo's .git. */
  net?: Fetching['kind'];
  /** The localhost ports this run may not reach; null when they could not be read (then none). */
  closed?: number[] | null;
  /** Uuli's proxy port for a download. */
  proxy?: number;
  /** How many `RUN_<n>` parameters name PATH folders programs may start from. */
  runs?: number;
  /** How many `READ_<n>` parameters name PATH folders under the login a run may read. */
  reads?: number;
  parents?: number;
  /** Whether `GIT` names the repo's git folder, when it is not the folder's own .git. */
  git?: boolean;
  previewFiles?: number;
  internet?: boolean;
  autoWorktree?: boolean;
  delegated?: boolean;
  workerSetup?: boolean;
  workerPreview?: boolean;
  identity?: boolean;
  checkout?: boolean;
  writableCheckout?: boolean;
}

/**
 * The profile for one run. Later rules win, so each line narrows or reopens what the ones above
 * say. Paths come in as parameters (`-D`), never written into the text, so no name can break out.
 */
export function profile(scratch: boolean, o: ProfileOptions = {}): string {
  const deny = (what: string, paths: string[]) =>
    paths.length ? `(deny ${what} ${paths.join(' ')})` : '';
  const home = (p: string) => `(subpath (string-append (param "LOGIN") ${q('/' + p)}))`;
  const ports = (o.closed ?? []).filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  const local = (p: number | '*') =>
    `(remote ip4 ${q(`localhost:${p}`)}) (remote ip6 ${q(`localhost:${p}`)})`;
  const nums = (n: number | undefined, name: string) =>
    Array.from({ length: n ?? 0 }, (_, i) => `(subpath (param "${name}_${i}"))`);
  const gitDirs = ['(subpath (string-append (param "FOLDER") "/.git"))'].concat(
    o.git ? ['(subpath (param "GIT"))'] : []
  );
  const gitShut = (base: string) =>
    ['config', 'hooks', 'info'].map((p) => `(subpath (string-append ${base} "/${p}"))`).join(' ');
  return [
    '(version 1)',
    '(allow default)',
    // The network: localhost, but not a port another program listens on, and Unix sockets in the
    // run's own temp folder. Each family apart: one rule for both misses ::1 in a later deny.
    '(deny network*)',
    // The supervisor also checks for non-local TCP listeners. Preserve the local port exclusions.
    o.internet && !o.net
      ? '(allow network-outbound (remote ip4 "*:*") (remote ip6 "*:*") (remote unix-socket (literal "/private/var/run/mDNSResponder")))'
      : '',
    o.closed === null
      ? `(deny network-outbound ${local('*')})`
      : `(allow network-outbound ${local('*')})`,
    ports.length ? `(deny network-outbound ${ports.map(local).join(' ')})` : '',
    o.proxy ? `(allow network-outbound ${local(o.proxy)})` : '',
    o.identity ? '' : '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote unix-socket (subpath (param "TMP"))))',
    // Writes: the folder and the run's temp folder, never a .git, AI app folder or hook folder.
    '(deny file-write* (subpath "/"))',
    '(allow file-write* (subpath (param "FOLDER")) (subpath (param "TMP")) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/tty") (regex #"^/dev/fd/"))',
    '(deny file-write* (regex (param "FOLDER_SHUT")))',
    // A package.json (its scripts run later) changes only through edit_file, held for Apply, or
    // a download, which runs only its manager. Never one a package keeps in node_modules.
    o.net || o.autoWorktree
      ? ''
      : '(deny file-write* (regex (param "FOLDER_PACKAGE")))\n(allow file-write* (regex #"/node_modules/(.*/)?package\\.json$"))',
    o.net && !o.autoWorktree ? `(allow file-write* ${FETCH_CACHES.map(home).join(' ')})` : '',
    o.net === 'git' || o.net === 'clone'
      ? `(allow file-write* ${gitDirs.join(' ')})\n(deny file-write* ${gitShut('(param "FOLDER") "/.git"')}${o.git ? ' ' + gitShut('(param "GIT")') : ''})`
      : '',
    // A clone makes its own repo's .git, config and all, in a folder inside.
    o.net === 'clone' ? '(allow file-write* (regex (param "FOLDER_NESTED_GIT")))' : '',
    // The identity check has a disposable working directory and read-only dependencies.
    o.identity
      ? '(deny file-write* (subpath "/"))\n(allow file-write* (subpath (param "TMP")) (literal "/dev/null"))'
      : '',
    // The tool's installation directory is never a write grant. Only reopen the selected checkout.
    o.identity && o.checkout && o.writableCheckout
      ? [
          '(allow file-write* (subpath (param "CHECKOUT")))',
          '(deny file-write* (regex (param "FOLDER_SHUT")) (regex (param "FOLDER_PACKAGE")) (regex (param "LOGIN_KEYS")))'
        ].join('\n')
      : '',
    // Team scripts can run arbitrary project code. Open system runtimes and
    // the selected checkout, without exposing adjacent projects or other temp runs.
    o.autoWorktree
      ? [
          '(deny file-read* (subpath "/"))\n(allow file-read-metadata (subpath "/"))',
          '(allow file-read* (literal "/") (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/opt") (subpath "/Library/Developer") (subpath "/Library/Frameworks") (subpath "/private/etc") (subpath "/private/var/db/dyld") (subpath "/dev") (subpath "/Applications/Xcode.app/Contents/Developer"))'
        ].join('\n')
      : '',
    // Reads: a scratch copy reads nothing of the login's home; a real one nothing of its
    // Library, its dot-folders, another repo's .git or a key file. Then the tools reopen.
    // A path's metadata stays readable, so a tool can find its way through a shut folder.
    scratch
      ? '(deny file-read* (subpath (param "LOGIN")))'
      : `(deny file-read* ${home('Library')} (regex (param "LOGIN_DOTS")) (regex (param "LOGIN_KEYS")))`,
    '(allow file-read-metadata (subpath (param "LOGIN")))',
    '(deny file-read* (regex #"/\\.git(/|$)"))',
    `(allow file-read* ${[...TOOL_DIRS.filter((p) => !o.autoWorktree || !/^(?:\.git|\.config\/git|go$|Library\/Developer)/.test(p)).map(home), ...nums(o.reads, 'READ')].join(' ')} (subpath (param "FOLDER")) (subpath (param "TMP"))${o.git ? ' (subpath (param "GIT"))' : ''})`,
    ...Array.from(
      { length: o.parents ?? 0 },
      (_, i) => '(allow file-read-data (literal (param "PARENT_' + i + '")))'
    ),
    // Keys, logins and AI apps' data, and Uuli's own, whatever opened them above.
    o.checkout ? '(allow file-read* (subpath (param "CHECKOUT")))' : '',
    // Connected commands and identity checks both start with the home closed.
    // Reapply key and Git exclusions after reopening approved code and tool paths.
    ...(o.identity || o.checkout
      ? [
          '(deny file-read* (regex (param "LOGIN_KEYS")))',
          '(deny file-read* (regex #"/\\.git(/|$)"))'
        ]
      : []),
    deny('file-read*', SECRET_DIRS.map(home)),
    '(deny file-read* file-write* (subpath (param "UULI")) (subpath (param "LOGS")))',
    // Each AI call's own folder, which holds the turn's token for Uuli's tools.
    '(deny file-read* file-write* (regex #"/uuli-ai-[^/]+(/|$)"))',
    '(deny file-read* file-write* (regex #"/\\.(env|dev\\.vars)(\\.[^/]+)*$"))',
    o.identity || o.autoWorktree
      ? ''
      : '(allow file-read* file-write* (regex #"/\\.(env|dev\\.vars)\\.(example|sample|template|dist)$"))',
    // Only a verified Auto assignment can persist command and preview output.
    o.delegated || o.workerPreview
      ? [
          '(deny network*)',
          o.workerPreview && !o.delegated
            ? '(allow network-bind network-inbound (local ip "localhost:*"))'
            : '',
          // Only the approved package manager writes here. Keep
          // every local service except the registry proxy unreachable.
          (o.workerSetup || o.autoWorktree) && o.delegated && o.net === 'packages' && o.proxy
            ? `(allow network-outbound ${local(o.proxy)})`
            : o.autoWorktree
              ? ''
              : '(deny file-write* (subpath (param "FOLDER")))',
          o.autoWorktree
            ? '(deny file-read* file-write* (regex #"/([^/]*\\.(pem|p8|p12|key|keychain-db|pfx|kdbx|keystore|jks|gpg|asc)|id_(rsa|dsa|ecdsa|ed25519)|\\.npmrc|\\.netrc|\\.pypirc)$"))'
            : '',
          '(deny file-read* (regex (param "LOGIN_KEYS")))'
        ].join('\n')
      : '',
    // Programs: only from the system's and developer tools' places, PATH, the tools and the folder.
    ...Array.from(
      { length: o.previewFiles ?? 0 },
      (_, i) => '(allow file-read* (literal (param "PREVIEW_' + i + '")))'
    ),
    '(deny process-exec*)',
    `(allow process-exec* ${[
      ...RUN_FROM.map((p) => `(subpath ${q(p)})`),
      '(regex #"^/Applications/Xcode[^/]*\\.app/Contents/Developer/")',
      ...TOOL_DIRS.map(home),
      ...(o.writableCheckout ? ['(subpath (param "CHECKOUT"))'] : []),
      ...nums(o.runs, 'RUN')
    ].join(' ')} (subpath (param "FOLDER")) (subpath (param "TMP")))`,
    // Nothing that opens, brings forward or plays anything; never an app bundle's own program.
    deny('process-exec*', [
      ...NEVER_RUN.map((p) => `(literal ${q(p)})`),
      '(regex #"\\.app/Contents/MacOS/")'
    ]),
    // But Python's own stub inside its framework, which every macOS python starts through.
    '(allow process-exec* (regex #"/Python3?\\.framework/Versions/[^/]+/Resources/Python\\.app/Contents/MacOS/Python$"))',
    deny(
      'mach-lookup',
      NEVER_ASK.map((n) => `(global-name ${q(n)})`)
    ),
    '(deny mach-lookup (global-name-regex #"^com\\.apple\\.lsd\\."))',
    // No launchd job of its own, and no signal to a process outside the box.
    '(deny job-creation)',
    '(deny signal)',
    '(allow signal (target same-sandbox))'
  ]
    .filter(Boolean)
    .join('\n');
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * The repo's shared git folder when the folder is a worktree (its `.git` a file naming another
 * place), or null when its .git is its own folder or there is none.
 */
export function gitFolderOf(folder: string): string | null {
  try {
    const text = readFileSync(join(folder, '.git'), 'utf8');
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (!m) return null;
    const dir = resolve(folder, m[1].trim());
    const common = existsSync(join(dir, 'commondir'))
      ? resolve(dir, readFileSync(join(dir, 'commondir'), 'utf8').trim())
      : dir;
    return real(common);
  } catch {
    return null;
  }
}

/**
 * Where programs on PATH may start from: each absolute PATH folder, and outside the login the
 * folder above one named bin (its programs often link there). `reads` are the PATH folders under
 * the login a run may read, so their programs can start; a secret folder stays shut.
 */
export function pathPlaces(path: string, login: string): { runs: string[]; reads: string[] } {
  const runs = new Set<string>();
  const reads = new Set<string>();
  for (const dir of path.split(':')) {
    if (!isAbsolute(dir)) continue;
    const r = real(dir);
    if (r === login || r === '/') continue;
    runs.add(r);
    if (r.startsWith(login + '/')) reads.add(r);
    else if (/\/s?bin$/.test(r) && r.lastIndexOf('/') > 0) runs.add(r.slice(0, r.lastIndexOf('/')));
  }
  return { runs: [...runs], reads: [...reads] };
}

/** Why a box cannot run here, in Uuli's words, or null when it can. */
export function boxMissing(): string | null {
  if (desktopBoxAvailable()) return null;
  const off = unavailable('live-commands');
  if (off) return 'Work session checks and commands are unavailable on this computer.';
  if (!existsSync(SANDBOX_EXEC))
    return "This Mac's sandbox is missing. Work session commands need the sandbox.";
  return null;
}

export function permissionFailure(output: string) {
  return /\b(?:EPERM|EACCES|operation not permitted|permission denied|sandbox_apply)\b/i.test(
    output
  );
}

/** How a boxed run ended. */
export interface BoxResult {
  permissionFailure?: true;
  cliStatus?: string;
  previewIssue?: string;
  started: boolean;
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  ms: number;
  /** The tail of what it printed, both streams together, cut to the caps. */
  out: string;
  /** How many characters it printed in all. */
  printed: number;
  /** Uuli's own words when it did not start. */
  why?: string;
}

// Publish complete lines only. Never emit half of a Keychain value across two chunks.
// Multiline values are masked in the final result without live previews.
export function boundOutput(values: string[], send: (tail: string) => void) {
  const limit = 8192;
  const keep = captureSize(limit, values);
  const multiline = values.some((value) => value.includes('\n'));
  let held = '';
  let scheduled: NodeJS.Timeout | undefined;
  const publish = (done = false) => {
    scheduled = undefined;
    const text = done ? held : held.slice(0, held.lastIndexOf('\n') + 1);
    if (!text) return;
    send(filteredOutput(text, values, Math.max(0, text.length - limit)));
  };
  return {
    push(chunk: string) {
      if (multiline) return;
      held = (held + chunk).slice(-keep);
      scheduled ??= setTimeout(publish, 250).unref();
    },
    finish() {
      clearTimeout(scheduled);
      publish(true);
    }
  };
}

const LONG_OUTPUT_NOTICE = '(showing the end of long output)\n';

export function plainCommandOutput(run: Pick<BoxResult, 'out' | 'printed'>) {
  return (run.printed > OUT_CHARS ? LONG_OUTPUT_NOTICE : '') + tailOf(run.out);
}

// Capture includes an overlap for values spanning the output limit.
export function connectedOutput(
  run: Pick<BoxResult, 'out' | 'printed'>,
  values: string[],
  limit = OUT_CHARS
) {
  const truncated = run.printed > limit;
  const clean = filteredOutput(run.out, values, Math.max(0, run.out.length - limit));
  return truncated || clean.length > limit ? LONG_OUTPUT_NOTICE + clean.slice(-limit) : clean;
}

/** The last `OUT_LINES` lines and `OUT_CHARS` characters of `text`. */
export function tailOf(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let out = lines.slice(-OUT_LINES).join('\n');
  if (out.length > OUT_CHARS) out = out.slice(-OUT_CHARS);
  return out;
}

/**
 * The environment a download adds: Uuli's proxy for every manager, and each manager's own switch
 * that keeps a package's scripts and builds from running (npm, pnpm and yarn scripts; pip and uv
 * builds from source). Set here, so a config file in the folder cannot turn them back on.
 */
export function fetchEnv(port: number, scripts = false): NodeJS.ProcessEnv {
  const proxy = `http://127.0.0.1:${port}`;
  return {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'localhost,127.0.0.1,::1',
    npm_config_https_proxy: proxy,
    npm_config_proxy: proxy,

    YARN_HTTPS_PROXY: proxy,
    YARN_HTTP_PROXY: proxy,
    CARGO_HTTP_PROXY: proxy,
    ...(!scripts && {
      npm_config_ignore_scripts: 'true',
      YARN_ENABLE_SCRIPTS: 'false',
      YARN_IGNORE_SCRIPTS: 'true',
      PIP_ONLY_BINARY: ':all:',
      UV_NO_BUILD: '1',
      UV_NO_INSTALL_PROJECT: '1'
    })
  };
}

/**
 * Runs `argv` in `folder` inside the box. `cwd` may be a folder inside it. A download (`net`) runs
 * its own `argv` instead, never through a shell. Ends the whole process group at `ms` or when
 * `signal` fires. Never throws.
 */
export async function runBoxed(opts: {
  worktreeCommon?: string;
  autoWorktree?: boolean;
  delegated?: boolean;
  workerSetup?: boolean;
  folder: string;
  argv: string[];
  cwd?: string;
  ms?: number | null;
  signal?: AbortSignal;
  /** Managed previews renew only with their session. */
  preview?: {
    developer?: boolean;
    workerPreview?: boolean;
    portClaim?: PreviewPortClaim;
    evidence?: ReturnType<typeof previewEvidence>;
    internet?: boolean;
    variables?: Record<string, string>;
    workerBindings?: boolean;
    files?: string[];
    remaining: () => number;
    port: number;
    onGroup: (pid: number) => void;
  };
  /** One explicitly reviewed identity check. Revalidate and read Keychain only at spawn. */
  identity?: () => Promise<Record<string, string> | null>;
  /** A pinned executable with a disposable home and explicit checkout access. */
  connected?: {
    checkout: string;
    developer?: boolean;
    output?: (tail: string) => void;
    variables: () => Promise<Record<string, string> | null>;
  };
  /** A download the user allowed: its hosts, through Uuli's proxy, and the caches (`fetches.ts`). */
  net?: Net;
}): Promise<BoxResult> {
  const t0 = performance.now();
  const missing = boxMissing();
  const none = (why: string): BoxResult => ({
    started: false,
    code: null,
    signal: null,
    timedOut: false,
    ms: 0,
    out: '',
    printed: 0,
    why
  });
  if (missing) return none(missing);
  if (
    opts.autoWorktree &&
    ((!opts.delegated && !opts.preview?.workerPreview) ||
      opts.connected ||
      opts.identity ||
      opts.preview?.internet ||
      opts.preview?.files?.length ||
      (opts.net && opts.net.kind !== 'packages'))
  )
    return none('Invalid team command.');
  if (process.platform !== 'darwin') return runDesktopBox(opts);
  const net = opts.net || null;
  if (
    opts.workerSetup &&
    (!opts.delegated || net?.kind !== 'packages' || opts.preview || opts.cwd !== opts.folder)
  )
    return none('Invalid team setup.');
  if (net && !net.argv.length) return none('The download had no command, so nothing ran.');
  // A download cannot inherit the preview's wider access. Limit online services to
  // the worktree, approved files and developer tools under the user's home.
  if (opts.connected && (opts.identity || !opts.argv.length)) return none('Invalid connected run.');
  const isolated = opts.identity ?? opts.connected?.variables;
  if (
    isolated &&
    (net ||
      opts.preview ||
      opts.cwd ||
      !isAbsolute(opts.argv[0]) ||
      (!opts.connected && !identityQuery(opts.argv.slice(1))))
  )
    return none('Unsupported identity check.');
  const internet = !net && (!!isolated || opts.preview?.internet === true);
  const folder = real(opts.folder);
  const login = real(homedir());
  const base = join(real(tmpdir()), 'uuli-box');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const tmp = real(mkdtempSync(join(base, 'run-')));
  mkdirSync(join(tmp, 'npm'), { recursive: true });
  const scratch = isScratchCopy() || !!process.env.UULI_SCAN_HOME;
  // Check the registered path before trusting a linked checkout's Git marker.
  // Auto workers can read the shared database only during offline commands.
  const offline = !isolated && !opts.connected && !opts.preview && !net;
  const common = isolated ? null : gitFolderOf(folder);
  const registered = opts.worktreeCommon && common === opts.worktreeCommon;
  const git = opts.autoWorktree
    ? offline && opts.delegated && registered
      ? common
      : undefined
    : opts.worktreeCommon && !registered
      ? undefined
      : common;
  const path = process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin';
  const places = pathPlaces(path, login);
  if (opts.autoWorktree) {
    places.reads = places.reads.filter((dir) =>
      /\/\.(nvm|volta|asdf|fnm|bun|cargo|rustup)\//.test(dir)
    );
    const runtime = real(process.execPath);
    if (/\/bin\/node$/.test(runtime))
      places.reads.push(resolve(runtime, '..'), resolve(runtime, '../../lib/node_modules'));
  }
  const parents = new Set<string>();
  if (opts.autoWorktree)
    for (const dir of [folder, tmp, ...places.reads]) {
      for (let parent = resolve(dir, '..'); parent !== '/'; parent = resolve(parent, '..'))
        parents.add(parent);
    }
  const writable = opts.connected?.developer ? real(opts.connected.checkout) : undefined;
  const params: Record<string, string> = {
    FOLDER: folder,
    ...Object.fromEntries([...parents].map((p, i) => ['PARENT_' + i, p])),
    ...(opts.connected ? { CHECKOUT: real(opts.connected.checkout) } : {}),
    TMP: tmp,
    LOGIN: login,
    // The login's dot-folders and key files: shut unless a tool folder reopens them.
    LOGIN_DOTS: `^${literal(login)}/\\.[^/]+(/.*)?$`,
    LOGIN_KEYS: `^${literal(login)}/(.*/)?([^/]*\\.(p8|p12|pfx|pem|key|kdbx|keystore|jks|keychain|keychain-db|gpg|asc)|id_(rsa|dsa|ecdsa|ed25519)(\\.pub)?)$`,
    FOLDER_SHUT: `^${literal(writable ?? folder)}/(.*/)?(${NEVER_WRITE.map(literal).join('|')})(/|$)`,
    FOLDER_NESTED_GIT: `^${literal(folder)}/.+/\\.git(/|$)`,
    FOLDER_PACKAGE: `^${literal(writable ?? folder)}/(.*/)?package\\.json$`,
    UULI: real(uuliHome()),
    LOGS: real(logsDir()),
    ...(git ? { GIT: git } : {}),
    ...Object.fromEntries((opts.preview?.files ?? []).map((p, i) => ['PREVIEW_' + i, p])),
    ...Object.fromEntries(places.runs.map((p, i) => [`RUN_${i}`, p])),
    ...Object.fromEntries(places.reads.map((p, i) => [`READ_${i}`, p]))
  };
  let door: Door | null = null;
  const ended = boxRunning(writable ?? folder, opts.preview?.developer);
  try {
    if (net?.prepareCache) {
      try {
        await net.prepareCache(join(tmp, 'npm'));
      } catch (error) {
        return none(packageProblem(error));
      }
    }
    if (net) {
      try {
        door = await openDoor(net.hosts);
      } catch {
        return none('Uuli could not open the way to the registry, so nothing ran.');
      }
    }
    let cwd = opts.cwd ? real(opts.cwd) : folder;
    const scratchRoot = join(tmp, 'project');
    const packageRun =
      !opts.autoWorktree &&
      (opts.delegated || opts.preview?.workerPreview) &&
      (opts.preview || !inspectCheckout(opts.argv)) &&
      !net &&
      !internet &&
      !opts.preview?.files?.length &&
      (cwd === folder || cwd.startsWith(folder + '/')) &&
      (existsSync(join(folder, 'package.json')) || existsSync(join(cwd, 'package.json')));
    if (packageRun) {
      try {
        await snapshotProject(folder, scratchRoot, opts.signal, true);
        cwd = join(scratchRoot, relative(folder, cwd));
      } catch {
        return none('Could not prepare temporary storage for the team check.');
      }
    }
    const shut = isolated ? null : await closedPorts(folder);
    const proxy = door?.port;
    const closed = shut && proxy ? shut.filter((p) => p !== proxy) : shut;
    // Settings, logs and caches live only as long as this process group. Keep
    // LOGIN in the sandbox profile pointed at the real home so its denials hold.
    const home = join(tmp, 'home');
    mkdirSync(home, { mode: 0o700 });
    // The /usr/bin/git shim tries to run xcodebuild inside the sandbox.
    let commandBins = path;
    if (offline && registered) {
      const { macGitPath } = await import('./worktree.ts');
      const executable = await macGitPath();
      if (executable) {
        const bin = join(tmp, 'bin');
        mkdirSync(bin);
        symlinkSync(executable, join(bin, 'git'));
        commandBins = bin + ':' + path;
      }
    }
    const env: NodeJS.ProcessEnv = {
      PATH:
        isolated || opts.preview || net
          ? path
          : commandPath(commandBins, folder, opts.cwd ?? folder),
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
      // Connected Developer builds use the disposable HOME for writable package caches.
      // Offline builds need to find the toolchains and modules already installed
      // in these approved locations. Their read and download rules stay in profile().
      ...(existsSync(join(login, '.rustup')) ? { RUSTUP_HOME: join(login, '.rustup') } : {}),
      ...(!opts.autoWorktree && !writable && existsSync(join(login, '.cargo'))
        ? { CARGO_HOME: join(login, '.cargo') }
        : {}),
      ...(!opts.autoWorktree && !writable && existsSync(join(login, 'go'))
        ? { GOPATH: join(login, 'go') }
        : {}),
      TMPDIR: tmp + '/',
      USER: process.env.USER ?? '',
      LOGNAME: process.env.LOGNAME ?? process.env.USER ?? '',
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      SHELL: '/bin/bash',
      TERM: 'dumb',
      CI: '1',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      npm_config_cache: join(tmp, 'npm'),
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
      ...(proxy ? fetchEnv(proxy, opts.autoWorktree) : {})
    };
    const managed =
      opts.preview && !net
        ? previewProcess(cwd, opts.argv, opts.preview.onGroup, opts.signal)
        : undefined;
    const sandbox = [
      '-p',
      profile(scratch || internet || !!opts.delegated || !!opts.preview?.workerPreview, {
        workerPreview: opts.preview?.workerPreview,
        autoWorktree: opts.autoWorktree,
        delegated: opts.delegated,
        workerSetup: opts.workerSetup,
        internet,
        identity: !!isolated,
        checkout: !!opts.connected,
        writableCheckout: !!writable,
        ...(net ? { net: net.kind } : {}),
        closed,
        ...(proxy ? { proxy } : {}),
        runs: places.runs.length,
        reads: places.reads.length,
        parents: parents.size,
        previewFiles: opts.preview?.files?.length,
        git: !!git
      }),
      ...Object.entries(params).flatMap(([k, v]) => ['-D', `${k}=${v}`])
    ];
    const args = [...sandbox, ...(net ? net.argv : (managed?.argv ?? opts.argv))];
    const preview = opts.preview;
    const ms = preview ? preview.remaining() : (opts.ms ?? null);
    if (opts.signal?.aborted || (ms !== null && (!Number.isFinite(ms) || ms <= 0)))
      return none('The session ended.');
    if (preview) {
      for (const [key, value] of Object.entries(preview.variables ?? {})) {
        if (!appVariable(key) || Object.hasOwn(env, key))
          return none('Reserved environment variable.');
        env[key] = value;
      }
      if (preview.workerBindings) env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'true';
      if (preview.port) env.PORT = String(preview.port);
      env.HOST = '127.0.0.1';
      env.BROWSER = 'none';
    }
    let connectedValues: string[] = [];
    if (isolated) {
      const variables = await isolated();
      if (!variables || !Object.keys(variables).length || opts.signal?.aborted)
        return none('The saved connection or approval changed.');
      if (opts.connected) connectedValues = Object.values(variables);
      for (const [key, value] of Object.entries(variables)) {
        if (!appVariable(key) || Object.hasOwn(env, key))
          return none('Reserved environment variable.');
        env[key] = value;
      }
    }
    const evidence = preview ? (preview.evidence ?? previewEvidence()) : undefined;
    const live = opts.connected?.output && boundOutput(connectedValues, opts.connected.output);
    if (preview?.portClaim && !preview.portClaim.handoff(preview.port))
      return none('The preview reservation changed. Nothing ran.');
    const follow =
      managed && packageRun
        ? followWorkerEdits(folder, scratchRoot, sandbox, managed.signal)
        : undefined;
    const r = await runGrouped(SANDBOX_EXEC, args, {
      cwd: opts.connected ? params.CHECKOUT : isolated ? home : cwd,
      env,
      ms,
      keep: captureSize(HOLD_BYTES, connectedValues),
      observe: evidence?.observe,
      onOutput: live?.push,
      onGroup: managed?.onGroup,
      renewFor: preview?.remaining,
      signal: follow?.signal ?? managed?.signal ?? opts.signal ?? new AbortController().signal
    })
      .finally(follow?.close)
      .finally(managed?.finish);
    live?.finish();
    if (!r.started) return none("This Mac's sandbox could not start, so nothing ran.");
    const refused = door?.refused ?? [];
    const note =
      net && refused.length
        ? `\n[Uuli's box refused ${refused.join(', ')}: this download may reach only ${net.hosts.join(', ')}.]`
        : '';
    return {
      started: true,
      code: r.code,
      signal: r.signal,
      timedOut: r.timedOut,
      ms: Math.round(performance.now() - t0),
      ...(preview && r.code !== 0
        ? { previewIssue: previewAdvice(evidence?.issue() ?? 'unknown', internet) }
        : {}),
      // Preserve only a flag when early errors would fall off the displayed tail.
      ...(!preview && !opts.connected && !net && r.code !== 0 && permissionFailure(r.out)
        ? { permissionFailure: true as const }
        : {}),
      // Only the runner sees raw connected output, including stderr and failed runs.
      ...(opts.connected ? { cliStatus: commandStatus(r) } : {}),
      out: preview
        ? ''
        : opts.connected
          ? connectedOutput(r, connectedValues, HOLD_BYTES)
          : tailOf(r.out + note),
      printed: r.printed
    };
  } finally {
    await door?.close();
    rmSync(tmp, { recursive: true, force: true });
    ended();
  }
}
