import { logApproval } from '../approval-history.ts';
// A tool installed with the user's yes: a chat's AI asks with install_tool (a manager, a package,
// why, and `because`), and the consent gate decides: the install runs now when `because` is found in
// what the user typed this turn, and otherwise an Install card waits for their click. Nothing here
// reads what their words mean (docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md). Four managers only (Homebrew, npm, pipx or pip, uv), with fixed
// arguments: never a script from a URL, never sudo, never a name that is not a package's name. It
// runs outside the box, as the user, with the internet, 10 minutes at most, and ends its whole
// process group. The registry is written in the ledger first; the install is kept with Uninstall as
// its Undo. Uuli never installs Homebrew itself. docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccessChoice, BecauseSaid } from '@uuli/contract';
import { findTool, pathDirs, pathList, runGrouped, unavailable } from '@uuli/platform';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import { tailOf } from './box.ts';
import { isScratchCopy } from '../homes.ts';
import { chatConsent, whyWaiting } from './consent.ts';
import { boxRunning } from './guard.ts';
import { changesDir, newId } from './journal.ts';
import { cutLine, said, waitingFor, withoutSecrets, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';

export type Manager = 'brew' | 'npm' | 'pipx' | 'pip' | 'uv';
export const MANAGERS: readonly Manager[] = ['brew', 'npm', 'pipx', 'pip', 'uv'];

/** How long an install or an uninstall may take; the whole process group ends then. */
export const INSTALL_MS = 10 * 60_000;
/** What the card keeps of the output: the last lines and characters. */
export const CARD_LINES = 40;
export const CARD_CHARS = 4_000;

/** Homebrew's own install line, from brew.sh, for the user to paste in Terminal themselves. */
export const BREW_LINE =
  '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

/** Each manager in words: its name, where a package comes from, and the ledger's destination. */
export const MANAGER_WORDS: Record<Manager, { name: string; from: string; to: string }> = {
  brew: { name: 'Homebrew', from: "Homebrew's own packages (formulae.brew.sh)", to: 'homebrew' },
  npm: { name: 'npm', from: 'the npm registry (registry.npmjs.org)', to: 'npm' },
  pipx: { name: 'pipx', from: 'PyPI, the Python package index (pypi.org)', to: 'pypi' },
  pip: { name: 'pip', from: 'PyPI, the Python package index (pypi.org)', to: 'pypi' },
  uv: { name: 'uv', from: 'PyPI, the Python package index (pypi.org)', to: 'pypi' }
};

/** The program each manager runs as. */
const PROGRAM: Record<Manager, string> = {
  brew: 'brew',
  npm: 'npm',
  pipx: 'pipx',
  pip: 'python3',
  uv: 'uv'
};

/** What the user is told when a manager is not on this Mac. */
export function missingWords(m: Manager): string {
  if (m === 'brew')
    return `Homebrew is not on this Mac. Homebrew is the free installer most Mac tools come through. Uuli never installs it itself: to add it, paste this line in Terminal and follow what it says, then ask again.\n${BREW_LINE}`;
  if (m === 'npm')
    return 'npm is not on this Mac. It comes with Node.js; Uuli can install Node.js through Homebrew ("node").';
  if (m === 'pipx')
    return 'pipx is not on this Mac. Uuli can install it through Homebrew ("pipx").';
  if (m === 'uv') return 'uv is not on this Mac. Uuli can install it through Homebrew ("uv").';
  return 'Python is not on this Mac. Uuli can install it through Homebrew ("python").';
}

// ---- The shape of a package's name, checked in code -------------------------------------------

/** Characters no package name holds: spaces, shell signs, quotes, slashes back and forward. */
const NEVER = /[\s;&|$`<>(){}[\]'"\\*?!#,%]|:\/\/|\.\./;
const NPM = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9.^~=+-]+)?$/;
const BREW = /^[a-z0-9][a-z0-9+._@-]*$/;
const PYPI = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?(==[A-Za-z0-9.!+-]+)?$/;

export const SHAPE_REFUSED =
  "That is not a package's name. Uuli installs only by a package's plain name from its manager's own registry: no spaces, flags, paths, links or commands.";

/** Whether `name` has the shape of one package's name for `m`: no flags, links, paths or commands. */
export function packageShape(m: Manager, name: string): boolean {
  if (typeof name !== 'string' || !name || name.length > 120) return false;
  if (name.startsWith('-') || name.startsWith('.') || name.startsWith('/') || name.startsWith('~'))
    return false;
  if (NEVER.test(name)) return false;
  if (m === 'npm') return NPM.test(name);
  if (m === 'brew') return BREW.test(name);
  return PYPI.test(name);
}

/** The name without its version, which is what an uninstall takes. */
export function baseName(m: Manager, name: string): string {
  if (m === 'npm') return name.replace(/(.)@[^/]*$/, '$1');
  if (m === 'brew') return name;
  return name.replace(/==.*$/, '');
}

/** The exact program and arguments an install runs, or an uninstall. Never through a shell. */
export function installArgv(m: Manager, name: string, cask = false): string[] {
  switch (m) {
    case 'brew':
      return ['brew', 'install', ...(cask ? ['--cask'] : []), name];
    case 'npm':
      return ['npm', 'install', '--global', name];
    case 'pipx':
      return ['pipx', 'install', name];
    case 'pip':
      return ['python3', '-m', 'pip', 'install', '--user', name];
    case 'uv':
      return ['uv', 'tool', 'install', name];
  }
}

export function uninstallArgv(m: Manager, name: string, cask = false): string[] {
  const base = baseName(m, name);
  switch (m) {
    case 'brew':
      return ['brew', 'uninstall', ...(cask ? ['--cask'] : []), base];
    case 'npm':
      return ['npm', 'uninstall', '--global', base];
    case 'pipx':
      return ['pipx', 'uninstall', base];
    case 'pip':
      return ['python3', '-m', 'pip', 'uninstall', '--yes', base];
    case 'uv':
      return ['uv', 'tool', 'uninstall', base];
  }
}

/** What clears a manager's own copy of the download after an uninstall, or null when it keeps none. */
export function cleanupArgv(m: Manager, name: string): string[] | null {
  return m === 'brew' ? ['brew', 'cleanup', '--prune=all', baseName(m, name)] : null;
}

/** Asks the manager, on this Mac only, whether the package is there already. */
function hereArgv(m: Manager, name: string, cask = false): string[] {
  const base = baseName(m, name);
  switch (m) {
    case 'brew':
      return ['brew', 'list', ...(cask ? ['--cask'] : ['--formula']), '--versions', base];
    case 'npm':
      return ['npm', 'ls', '--global', '--depth=0', base];
    case 'pipx':
      return ['pipx', 'list', '--short'];
    case 'pip':
      return ['python3', '-m', 'pip', 'show', base];
    case 'uv':
      return ['uv', 'tool', 'list'];
  }
}

/** Whether a "is it there" answer says the package is there. */
function isHere(m: Manager, name: string, r: RunOut): boolean {
  if (!r.started || r.code !== 0) return false;
  const base = baseName(m, name).toLowerCase();
  const lines = r.out.toLowerCase().split('\n');
  if (m === 'npm') return r.out.toLowerCase().includes(` ${base}@`);
  if (m === 'pipx' || m === 'uv') return lines.some((l) => l.startsWith(`${base} `));
  if (m === 'brew') return r.out.trim().length > 0;
  return true;
}

/** "4.2MB" from what Homebrew prints ("123 files, 4.2MB"), "41 packages" from npm. */
export function sizeFrom(m: Manager, out: string): string | undefined {
  if (m === 'brew') {
    const b = [...out.matchAll(/(\d+) files?, ([\d.]+\s?[KMGT]?B)\b/g)].pop();
    if (b) return `${b[2]}, ${b[1]} files`;
  }
  if (m === 'npm') {
    const n = out.match(/added (\d+) packages?/);
    if (n) return `${n[1]} ${n[1] === '1' ? 'package' : 'packages'}`;
  }
  return undefined;
}

// ---- What Uuli keeps --------------------------------------------------------------------------

export type InstallState =
  | 'waiting'
  | 'running'
  | 'installed'
  | 'there'
  | 'failed'
  | 'missing'
  | 'dismissed'
  | 'uninstalling'
  | 'uninstalled';

/** One install a chat asked for, as Uuli keeps it in `changes/installs.json` (names, never file text). */
export interface Install {
  id: string;
  chat: string;
  /** The answer it shows under; null until the answer is written. */
  message: string | null;
  manager: Manager;
  name: string;
  cask: boolean;
  /** The AI's one sentence on why, as asked. */
  why: string;
  at: string;
  state: InstallState;
  /** The hash of the page's one-time code while it waits. */
  code?: string;
  /** How it was allowed: the user's click, or their own words this turn (the consent gate's find). */
  by?: 'click' | 'word';
  ledger?: string;
  ran?: { code: number | null; timedOut: boolean; seconds: number; out: string };
  size?: string;
  installed?: string;
  uninstalled?: string;
  /** Uninstall's own run, when there was one. */
  undo?: { code: number | null; seconds: number; out: string };
}

interface Store {
  items: Install[];
}

const file = () => join(changesDir(), 'installs.json');

function load(): Store {
  try {
    const s = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Store>;
    return { items: s.items ?? [] };
  } catch {
    return { items: [] };
  }
}

function save(s: Store): void {
  mkdirSync(changesDir(), { recursive: true, mode: 0o700 });
  const tmp = `${file()}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  renameSync(tmp, file());
}

function update(id: string, change: (i: Install) => void): Install | null {
  const s = load();
  const item = s.items.find((i) => i.id === id);
  if (!item) return null;
  change(item);
  save(s);
  return item;
}

export const getInstall = (id: string): Install | null =>
  load().items.find((i) => i.id === id) ?? null;

/** Every install a chat asked for, oldest first. */
export const installsOf = (chat: string): Install[] => load().items.filter((i) => i.chat === chat);

/** The tools Uuli installed and has not uninstalled, for Settings. */
export const installedTools = (): Install[] =>
  load().items.filter((i) => i.state === 'installed' || i.state === 'uninstalling');

/** Every tool Uuli installed, uninstalled since or not, for "What Uuli changed". */
export const installsMade = (): Install[] =>
  load().items.filter((i) => !!i.installed || i.state === 'installed');

/** Ties a turn's installs to the answer they show under, after the answer row is written. */
export function linkInstalls(chat: string, message: string): void {
  const s = load();
  let changed = false;
  for (const i of s.items)
    if (i.chat === chat && !i.message) {
      i.message = message;
      changed = true;
    }
  if (changed) save(s);
}

/** "Let Uuli install tools when you say yes": on only once the user turned it on; absent is off. */
export const installsOn = (access: Pick<AccessChoice, 'liveInstalls'> | null): boolean =>
  access?.liveInstalls === true;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Codes given to pages, by install id, until a run or a refusal spends them. On `globalThis`, so a
 * reload in development keeps them.
 */
const given: Map<string, string> = ((
  globalThis as { uuliInstallCodes?: Map<string, string> }
).uuliInstallCodes ??= new Map());

/**
 * The one-time Install code for the page; the install keeps only its hash. Every read gets the
 * same code until it is spent, so a second read (another window, the chat reading again) never
 * leaves the page holding a dead code, as the Apply card once did.
 */
export function installCode(id: string): string | null {
  const had = given.get(id);
  const now = load().items.find((i) => i.id === id);
  if (!now) return null;
  if (had && now.code && hash(had) === now.code) return had;
  const code = randomBytes(18).toString('base64url');
  if (!update(id, (i) => (i.code = hash(code)))) return null;
  given.set(id, code);
  return code;
}

/** The command as the card shows it. */
export const commandShown = (i: Pick<Install, 'manager' | 'name' | 'cask'>): string =>
  installArgv(i.manager, i.name, i.cask).join(' ');

// ---- Running ----------------------------------------------------------------------------------

export interface RunOut {
  started: boolean;
  code: number | null;
  timedOut: boolean;
  ms: number;
  out: string;
}

/** Runs one manager's program with fixed arguments; a stand-in replaces it in tests. */
export type Runner = (argv: string[], ms: number) => Promise<RunOut>;

/** Where a manager's program is, on the user's own PATH, or null. */
export type Finder = (program: string) => Promise<string | null>;

const realFind: Finder = async (program) => findTool(program, await pathDirs())?.file ?? null;

const realRun: Runner = async (argv, ms) => {
  const login = homedir();
  const env: NodeJS.ProcessEnv = {
    PATH: await pathList(),
    HOME: login,
    USER: process.env.USER ?? '',
    LOGNAME: process.env.LOGNAME ?? process.env.USER ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    SHELL: process.env.SHELL ?? '/bin/zsh',
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    TERM: 'dumb',
    CI: '1',
    NO_COLOR: '1',
    NONINTERACTIVE: '1',
    // Nothing but the package's name goes to the registry: no counts, no hints, no update first.
    HOMEBREW_NO_ANALYTICS: '1',
    HOMEBREW_NO_AUTO_UPDATE: '1',
    HOMEBREW_NO_ENV_HINTS: '1',
    HOMEBREW_NO_INSTALL_CLEANUP: '1',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PIP_NO_INPUT: '1'
  };
  const r = await runGrouped(argv[0], argv.slice(1), { cwd: login, env, ms, keep: 256 * 1024 });
  return { started: r.started, code: r.code, timedOut: r.timedOut, ms: r.ms, out: r.out };
};

/**
 * A test copy (a scratch copy, or a persona's copy with `UULI_SCAN_HOME`) shows a person who is not
 * this Mac's: it never installs or removes anything on the real Mac. Its installs and uninstalls
 * act out the run and change nothing, so a blind tester's "installs are fine" stays in its copy.
 */
const pretendRun: Runner = async (argv) => ({
  started: true,
  // "Is it there?" says no, so the install itself is acted out.
  code: argv.some((a) => a === 'ls' || a === 'list' || a === 'show') ? 1 : 0,
  timedOut: false,
  ms: 0,
  out: `Test copy: nothing was installed or removed on this Mac (${argv[0]}).`
});

const testCopy = () => isScratchCopy() || !!process.env.UULI_SCAN_HOME;

let runner: Runner = testCopy() ? pretendRun : realRun;
let finder: Finder = realFind;

/** Puts a stand-in in place of the real runner and finder (tests); null puts the real ones back. */
export function useInstallRunner(r: Runner | null, f: Finder | null = null): void {
  runner = r ?? (testCopy() ? pretendRun : realRun);
  finder = f ?? realFind;
}

/** The end of the output, for the card. */
function cardTail(out: string): string {
  const lines = tailOf(out).replace(/\r\n?/g, '\n').split('\n');
  let t = lines.slice(-CARD_LINES).join('\n');
  if (t.length > CARD_CHARS) t = t.slice(-CARD_CHARS);
  return t.trim();
}

/** One install or uninstall at a time. */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

/** Why installs cannot run here, or null. */
export function installsMissing(): string | null {
  return unavailable('live-commands') ? 'Uuli installs tools only on a Mac.' : null;
}

export type Asked =
  { ok: true; item: Install; fresh: boolean } | { ok: false; message: string; missing?: true };

/**
 * Records a chat's ask to install a package: an Install card under the answer, waiting for the
 * click. The same package asked again in the chat while it waits is the same card.
 */
export async function askInstall(opts: {
  chat: string;
  manager: Manager;
  name: string;
  cask?: boolean;
  why: string;
  now?: Date;
}): Promise<Asked> {
  const { chat, manager } = opts;
  const name = opts.name.trim();
  const cask = manager === 'brew' && opts.cask === true;
  if (!MANAGERS.includes(manager))
    return { ok: false, message: 'Uuli installs only through Homebrew, npm, pipx, pip or uv.' };
  if (!packageShape(manager, name)) return { ok: false, message: SHAPE_REFUSED };
  const off = installsMissing();
  if (off) return { ok: false, message: off };
  const s = load();
  const same = s.items.find(
    (i) =>
      i.chat === chat &&
      i.manager === manager &&
      i.name === name &&
      i.cask === cask &&
      (i.state === 'waiting' || i.state === 'running')
  );
  if (same) return { ok: true, item: same, fresh: false };
  const item: Install = {
    id: newId('i'),
    chat,
    message: null,
    manager,
    name,
    cask,
    why: opts.why.replace(/\s+/g, ' ').trim().slice(0, 240),
    at: (opts.now ?? new Date()).toISOString(),
    state: 'waiting'
  };
  if (!(await finder(PROGRAM[manager]))) {
    item.state = 'missing';
    s.items.push(item);
    save(s);
    return { ok: false, message: missingWords(manager), missing: true };
  }
  s.items.push(item);
  save(s);
  return { ok: true, item, fresh: true };
}

export type Ran = { ok: true; item: Install } | { ok: false; message: string; item?: Install };

/**
 * Runs a waiting install, on the user's click (with the page's one-time code) or on their own words
 * this turn that the consent gate found (`installTool`). The registry is written in the ledger first; nothing runs when the row cannot be written.
 * While it runs, Uuli's own pages answer only pages that were open before (`guard.ts`), so a
 * package's install script cannot press anything in Uuli.
 */
export function runInstall(
  id: string,
  by: { click: string } | { word: string },
  access: Pick<AccessChoice, 'liveInstalls'> | null
): Promise<Ran> {
  return oneAtATime(async () => {
    const item = getInstall(id);
    if (!item) return { ok: false, message: 'Uuli has no such install.' };
    if (!installsOn(access))
      return {
        ok: false,
        message: '"Let Uuli install tools when you say yes" is off in Settings.',
        item
      };
    if (item.state !== 'waiting')
      return { ok: false, message: 'This install is not waiting any more.', item };
    if ('click' in by) {
      if (!item.code || hash(by.click) !== item.code)
        return { ok: false, message: 'That Install button is out of date. Reload the chat.', item };
    } else if (!by.word.trim())
      return { ok: false, message: 'It waits for the user to press Install on its card.', item };
    await logApproval(item.chat, 'install', 'allowed');
    const off = installsMissing();
    if (off) return { ok: false, message: off, item };
    if (!(await finder(PROGRAM[item.manager]))) {
      update(id, (i) => ((i.state = 'missing'), delete i.code));
      return { ok: false, message: missingWords(item.manager), item };
    }
    // Already there: Uuli installs nothing, and offers no Uninstall of what it did not install.
    const here = await runner(hereArgv(item.manager, item.name, item.cask), 30_000);
    if (isHere(item.manager, item.name, here)) {
      const there = update(id, (i) => ((i.state = 'there'), delete i.code, (i.by = by2(by))));
      return { ok: true, item: there ?? item };
    }
    update(id, (i) => ((i.state = 'running'), delete i.code, (i.by = by2(by))));
    const gate = await openGate('install');
    const words = MANAGER_WORDS[item.manager];
    const ended = boxRunning();
    const r = await recorded(
      {
        gate,
        to: words.to,
        profile: null,
        model: null,
        tools: false,
        // What goes: the manager's request for one package by its name.
        bytes: Buffer.byteLength(item.name),
        pieces: 1
      },
      async () => {
        const run = await runner(installArgv(item.manager, item.name, item.cask), INSTALL_MS);
        return { ok: run.started && run.code === 0 && !run.timedOut, tokens: null, run };
      }
    ).finally(ended);
    if (r.ledgerId === null) {
      update(id, (i) => (i.state = 'waiting'));
      return {
        ok: false,
        message: 'Uuli could not write the record of this install first, so it installed nothing.',
        item
      };
    }
    const { run } = r.out;
    const done = update(id, (i) => {
      i.ledger = r.ledgerId ?? undefined;
      i.ran = {
        code: run.code,
        timedOut: run.timedOut,
        seconds: Math.round(run.ms / 100) / 10,
        out: cardTail(run.out)
      };
      const size = sizeFrom(i.manager, run.out);
      if (size) i.size = size;
      if (r.out.ok) {
        i.state = 'installed';
        i.installed = new Date().toISOString();
      } else i.state = 'failed';
    });
    return { ok: true, item: done ?? item };
  });
}

const by2 = (by: { click: string } | { word: string }): 'click' | 'word' =>
  'click' in by ? 'click' : 'word';

/** Drops a waiting install: the user said not now. */
export function dismissInstall(id: string): boolean {
  return !!update(id, (i) => {
    if (i.state === 'waiting') {
      i.state = 'dismissed';
      delete i.code;
    }
  });
}

/**
 * Uninstall, the Undo of an install: the manager's own uninstall of the same package, outside the
 * box like the install, nothing sent anywhere. Only what Uuli installed.
 */
export function uninstall(id: string): Promise<Ran> {
  return oneAtATime(async () => {
    const item = getInstall(id);
    if (!item) return { ok: false, message: 'Uuli has no such install.' };
    if (item.state !== 'installed')
      return {
        ok: false,
        message: 'Uuli did not install this, so it has nothing to uninstall.',
        item
      };
    if (!(await finder(PROGRAM[item.manager])))
      return { ok: false, message: missingWords(item.manager), item };
    update(id, (i) => (i.state = 'uninstalling'));
    const ended = boxRunning();
    let run: RunOut;
    try {
      run = await runner(uninstallArgv(item.manager, item.name, item.cask), INSTALL_MS);
      // Homebrew keeps the download in its cache; Uninstall takes that too, so nothing is left.
      const tidy = cleanupArgv(item.manager, item.name);
      if (tidy && run.started && run.code === 0) await runner(tidy, 60_000);
    } finally {
      ended();
    }
    const ok = run.started && run.code === 0 && !run.timedOut;
    const done = update(id, (i) => {
      i.undo = { code: run.code, seconds: Math.round(run.ms / 100) / 10, out: cardTail(run.out) };
      if (ok) {
        i.state = 'uninstalled';
        i.uninstalled = new Date().toISOString();
      } else i.state = 'installed';
    });
    return ok
      ? { ok: true, item: done ?? item }
      : {
          ok: false,
          message: `${MANAGER_WORDS[item.manager].name} could not uninstall ${item.name}.`,
          ...(done ? { item: done } : {})
        };
  });
}

/** An install as the page shows it. */
export function installView(i: Install) {
  const words = MANAGER_WORDS[i.manager];
  return {
    id: i.id,
    message: i.message,
    manager: words.name,
    name: i.name,
    kind: i.manager === 'brew' ? (i.cask ? 'app (cask)' : 'tool (formula)') : 'tool',
    from: words.from,
    why: i.why,
    command: commandShown(i),
    undoCommand: uninstallArgv(i.manager, i.name, i.cask).join(' '),
    state: i.state,
    at: i.at,
    ...(i.by ? { by: i.by } : {}),
    ...(i.size ? { size: i.size } : {}),
    ...(i.ran ? { ran: i.ran } : {}),
    ...(i.undo ? { undo: i.undo } : {}),
    ...(i.installed ? { installed: i.installed } : {}),
    ...(i.state === 'missing' ? { missing: missingWords(i.manager) } : {})
  };
}

export type InstallView = ReturnType<typeof installView>;

// ---- The chat's tool --------------------------------------------------------------------------

const INSTALLS_OFF =
  'Uuli cannot install tools in this chat: "Let Uuli install tools when you say yes" is off in Settings. Tell the user which tool the job needs.';

/**
 * install_tool: asks for an install. The Install card waits under the answer for their click,
 * always: an install script runs as the user, outside the box, and Uninstall cannot undo what it
 * did, so no words in the chat run one. The run-now path below is kept for a gate that someday
 * acts, and is never reached from a chat.
 */
export async function installTool(
  turn: LiveTurn,
  manager: Manager,
  name: string,
  why: string,
  cask: boolean,
  call: BecauseSaid = {}
): Promise<LiveRead> {
  if (turn.closed) return said('This question has ended.');
  const w = turn.write;
  if (!w || !turn.tools.installs) return said(INSTALLS_OFF);
  const asked = await askInstall({ chat: w.chat, manager, name, cask, why, now: turn.now });
  if (!asked.ok)
    return said(
      asked.missing
        ? `${asked.message}\nSay this to the user in your own words, with that line exactly as it is.`
        : asked.message
    );
  const { item } = asked;
  const shownCmd = commandShown(item);
  // Never undoable for consent: Uninstall cannot take back what an install script did.
  const v = chatConsent(turn, w.typed, {
    kind: 'install',
    tool: 'install_tool',
    undoable: false,
    ...(call.because !== undefined ? { because: call.because } : {}),
    ...(call.said ? { said: call.said } : {})
  });
  if (v.act !== 'act' || !v.because)
    return waitingFor(
      `The Install card for ${item.name} (${shownCmd}) is under your answer. Nothing is installed until the user presses Install there. ${whyWaiting(v)} Say which tool the job needs and why, in one sentence, and that the card is there.`
    );
  const r = await runInstall(item.id, { word: v.because }, turn.access);
  if (!r.ok) return said(r.message);
  const done = r.item;
  if (done.state === 'there')
    return said(`${done.name} is on this Mac already, so Uuli installed nothing.`);
  const ran = done.ran;
  const ended = !ran
    ? 'did not run'
    : ran.timedOut
      ? `stopped after ${ran.seconds} s, its time limit`
      : `ended with exit code ${ran.code ?? 'none'} after ${ran.seconds} s`;
  const { lines: out, held } = withoutSecrets((ran?.out ?? '').split('\n'));
  const result =
    done.state === 'installed'
      ? `Installed ${done.name}${done.size ? ` (${done.size})` : ''}, as the user asked. The card under the answer has Uninstall.`
      : `${done.name} did not install.`;
  return {
    heading: 'Installed just now, on this Mac',
    lines: [
      {
        cite: `install:${cutLine(done.name, 80)}`,
        text: '',
        label: `${shownCmd}, run just now`,
        passage: {
          passage: [out.join('\n').trim() || '(it printed nothing)', '', result].join('\n'),
          head: `Install · ${shownCmd} · ${ended}`,
          mine: false,
          file: true
        }
      }
    ],
    notes: held ? [`${held} lines that looked like a key or password were left out.`] : []
  };
}
