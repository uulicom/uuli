// One look at the screen for the pill: a picture of the window in front or of a region the user
// marked, and the words in it, read on this Mac by the helper `uuli-screen`
// (apps/desktop/helpers/screen.swift). A look lives in a folder of its own, readable by this user
// alone, until its answer is written or five minutes pass; nothing of it is kept.
// docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
//
// Where the helper comes from: Uuli.app carries it at <resources>/server/bin/uuli-screen, so macOS
// asks for Screen Recording for Uuli itself. Signed Dev uses the bundled helper matching the
// source hash. A changed source or an unsigned checkout builds into ~/Library/Caches/Uuli/helpers.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isSandboxed } from '@uuli/platform';
import type { Box, Shot, Strokes } from '#lib/screen/geometry.ts';
import { desktopDev, isScratchCopy } from '../homes.ts';

/** One line of words read in a picture, and where it is, in the picture's own pixels. */
export interface ScreenLine {
  text: string;
  box: Box;
}

/** A picture taken and read, waiting for its answer. */
export interface Look extends Shot {
  strokes?: Strokes;
  id: string;
  lines: ScreenLine[];
  /** The picture as taken. Never sent: `finishLook` makes the one that is. */
  taken: string;
  /** Its folder, removed with it. */
  dir: string;
  at: number;
}

/** What a look is of: the front window of a process, or a region in points. */
export type LookTarget = { pid: number } | { rect: Box };

/** Why no picture was taken. `blocked`: an app never pictured has a window in the look's place. */
export type NoLook = 'denied' | 'no-window' | 'unavailable' | 'failed' | 'blocked';

/** An app with a window in a look's place, as the helper found it. */
export interface OnScreen {
  bundle: string;
  app: string;
}

/** The longest side of a picture as sent: what the AI reads at full detail. */
export const SENT_LONG_SIDE = 1568;
/** How long a look waits for its answer: a timer removes it then (`takeLook`). */
const LOOK_MS = 5 * 60_000;
/** The most looks waiting at once; an older one gives way. */
const MOST_LOOKS = 6;
const HELPER_MS = 20_000;

type Answer = Record<string, unknown>;
type Runner = (req: Answer) => Promise<Answer>;

let standIn: Runner | null = null;

/** For tests: answer every request to the helper with `runner`. `null` takes it away. */
export function useLookRunner(runner: Runner | null): void {
  standIn = runner;
}

const SOURCE = join('apps', 'desktop', 'helpers', 'screen.swift');
let built: Promise<string | null> | null = null;

function sourceFile(): string | null {
  const starts = [process.cwd(), import.meta.dirname].filter((s): s is string => !!s);
  for (const start of starts) {
    let dir = resolve(start);
    for (;;) {
      const candidate = join(dir, SOURCE);
      if (existsSync(candidate)) return candidate;
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return null;
}

/** Builds the helper once into the cache folder; null without swiftc or a source. */
async function buildHelper(dev: boolean): Promise<string | null> {
  const src = sourceFile();
  if (!src) return null;
  const hash = createHash('sha256')
    .update(await readFile(src))
    .digest('hex')
    .slice(0, 12);
  const name = `uuli-screen-${hash}`;
  if (dev) {
    const signed = join(dirname(process.execPath), name);
    if (existsSync(signed)) return signed;
  }
  const dir = join(homedir(), 'Library', 'Caches', 'Uuli', 'helpers');
  const bin = join(dir, name);
  if (existsSync(bin)) return bin;
  await mkdir(dir, { recursive: true });
  // Built under a name of its own and moved into place, so a half-written file never runs.
  const part = `${bin}.${process.pid}.part`;
  const ok = await new Promise<boolean>((done) =>
    execFile(
      'swiftc',
      ['-O', '-target', 'arm64-apple-macos13.0', '-o', part, src],
      { timeout: 180_000 },
      (e) => done(!e)
    )
  );
  if (!ok) {
    await rm(part, { force: true });
    console.error('uuli: could not build the screen helper');
    return null;
  }
  await rename(part, bin);
  return bin;
}

/** The helper to run, or null off the Mac, or with no copy and no swiftc. */
async function screenHelper(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (process.platform !== 'darwin') return null;
  // Daily and Fresh Dev set UULI_RESOURCES to the checkout, which has no staged server.
  if (env.UULI_RESOURCES && !desktopDev(env)) {
    const bin = join(env.UULI_RESOURCES, 'server', 'bin', 'uuli-screen');
    return existsSync(bin) ? bin : null;
  }
  built ??= buildHelper(desktopDev(env)).catch(() => null);
  const bin = await built;
  if (!bin) built = null;
  return bin;
}

// Keep the same helper alive between locating the original field and confirming the edit.
export async function startEditor() {
  if (isSandboxed() || isScratchCopy()) return null;
  const bin = await screenHelper();
  if (!bin) return null;
  return execFile(bin, [], { timeout: 180_000, maxBuffer: 8 << 20 });
}

/** A single request on stdin, with one answer. */
function runHelper(bin: string, req: Answer): Promise<Answer> {
  return new Promise((done) => {
    const child = execFile(bin, [], { timeout: HELPER_MS, maxBuffer: 8 << 20 }, (err, stdout) => {
      try {
        done(JSON.parse(String(stdout).trim()) as Answer);
      } catch {
        done({ ok: false, why: 'failed', detail: err ? String(err.message) : 'no answer' });
      }
    });
    child.stdin?.end(JSON.stringify(req));
  });
}

/** Asks the helper. In a sandbox or a scratch copy with no stand-in, nothing looks at the screen. */
async function ask(req: Answer): Promise<Answer> {
  if (standIn) return standIn(req);
  if (isSandboxed() || isScratchCopy()) return { ok: false, why: 'unavailable' };
  const bin = await screenHelper();
  if (!bin) return { ok: false, why: 'unavailable' };
  return runHelper(bin, req);
}

/** Check the same helper that focuses the field. No prompt, window access or paste. */
export async function typingAccess(): Promise<boolean | null> {
  const got = await ask({ do: 'typing-access' });
  return got.ok === true && typeof got.allowed === 'boolean' ? got.allowed : null;
}

/**
 * Whether the running app has a text box with the typing focus, giving it to the lowest one in
 * its front window when none has. Keep an access refusal separate from a missing editor.
 */
export async function focusTextBox(
  bundle: string
): Promise<'already' | 'focused' | 'none' | 'denied' | 'unavailable'> {
  const got = await ask({ do: 'box', bundle });
  if (!got.ok && got.why === 'denied') return 'denied';
  const box = got.ok ? got.box : null;
  return box === 'already' || box === 'focused' || box === 'none' ? box : 'unavailable';
}

/** The time, and a timer: a test moves both by hand. */
export interface LookClock {
  now(): number;
  /** Runs `run` once, `ms` from now. Answers what `cancel` takes. */
  after(ms: number, run: () => void): unknown;
  cancel(timer: unknown): void;
}

const REAL_CLOCK: LookClock = {
  now: () => Date.now(),
  // Not held open for: a core that is quitting does not wait five minutes for a look.
  after: (ms, run) => setTimeout(run, ms).unref(),
  cancel: (timer) => clearTimeout(timer as NodeJS.Timeout)
};
let clock = REAL_CLOCK;

/** For tests: the clock every look's time limit runs on. `null` puts the real one back. */
export function useLookClock(next: LookClock | null): void {
  clock = next ?? REAL_CLOCK;
}

const looks = new Map<string, Look>();
/** Each waiting look's timer: it removes the look `LOOK_MS` after it was taken, asked or not. */
const timers = new Map<string, unknown>();

/** Removes a look's folder, pictures and all. */
function removeFiles(look: Look): void {
  rmSync(look.dir, { recursive: true, force: true });
}

/** Removes a waiting look, its pictures and its timer. */
export function dropLook(id: string): void {
  const look = looks.get(id);
  if (!look) return;
  looks.delete(id);
  clock.cancel(timers.get(id));
  timers.delete(id);
  removeFiles(look);
}

/**
 * Hands a waiting look to its ask, once: it leaves the waiting looks and its timer, so the time
 * limit cannot pull the picture from under the ask that is sending it. The ask must call
 * `endLook` when it is over, however it ends; an ask has its own time limit.
 */
export function claimLook(id: string, now = clock.now()): Look | null {
  const look = getLook(id, now);
  if (!look) return null;
  looks.delete(id);
  clock.cancel(timers.get(id));
  timers.delete(id);
  return look;
}

/** Removes a claimed look once its ask is over. */
export function endLook(look: Look): void {
  removeFiles(look);
}

const LOOK_DIR = 'uuli-look-';
let sweptLeftovers = false;

/**
 * Removes look folders five minutes old that no timer of this core holds: what a core that
 * stopped mid-look left behind. Exported for its test.
 */
export function sweepLeftovers(now: number): void {
  const held = new Set([...looks.values()].map((l) => l.dir));
  let names: string[] = [];
  try {
    names = readdirSync(tmpdir());
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(LOOK_DIR)) continue;
    const dir = join(tmpdir(), name);
    try {
      if (!held.has(dir) && now - statSync(dir).mtimeMs > LOOK_MS)
        rmSync(dir, { recursive: true, force: true });
    } catch {
      // Gone already, or not ours to remove.
    }
  }
}

/** Removes every look past its time, and the oldest beyond the most kept. */
function sweep(now: number): void {
  if (!sweptLeftovers) {
    sweptLeftovers = true;
    // By the real clock: these folders' dates are the file system's.
    sweepLeftovers(Date.now());
  }
  for (const look of looks.values()) if (now - look.at > LOOK_MS) dropLook(look.id);
  const byAge = [...looks.values()].sort((a, b) => a.at - b.at);
  for (const look of byAge.slice(0, Math.max(0, byAge.length - MOST_LOOKS + 1))) dropLook(look.id);
}

/** A look still waiting, or null once it was used or its time passed. */
export function getLook(id: string, now = clock.now()): Look | null {
  const look = looks.get(id);
  if (!look) return null;
  if (now - look.at >= LOOK_MS) {
    dropLook(id);
    return null;
  }
  return look;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function boxOf(v: unknown): Box | null {
  const o = (v ?? {}) as Record<string, unknown>;
  const [x, y, width, height] = [num(o.x), num(o.y), num(o.width), num(o.height)];
  return x === null || y === null || width === null || height === null
    ? null
    : { x, y, width, height };
}

function sizeOf(v: unknown): { width: number; height: number } | null {
  const o = (v ?? {}) as Record<string, unknown>;
  const [width, height] = [num(o.width), num(o.height)];
  return width && height && width > 0 && height > 0 ? { width, height } : null;
}

/** Whether macOS lets Uuli take a picture of the screen. `ask` shows macOS's own prompt, once. */
export async function screenAllowed(askNow = false): Promise<boolean> {
  const r = await ask({ do: askNow ? 'ask' : 'status' });
  return r.ok === true && r.allowed === true;
}

/** The apps the helper found, or null when it did not say: then nothing is pictured. */
function onScreen(v: unknown): OnScreen[] | null {
  if (!Array.isArray(v)) return null;
  return v.map((w: unknown) => {
    const o = (w ?? {}) as Record<string, unknown>;
    return {
      bundle: typeof o.bundle === 'string' ? o.bundle : '',
      app: typeof o.app === 'string' ? o.app : ''
    };
  });
}

const whyNot = (r: Answer): NoLook =>
  r.why === 'denied' || r.why === 'no-window' || r.why === 'unavailable' ? r.why : 'failed';

/**
 * Takes one picture and reads its words. `never` says which apps are never pictured. Every app
 * with a window in the look's place is judged, covered windows too, not only the app in front:
 * once before any picture is taken, and again from what the helper found as it took it, so a
 * window that came into the region meanwhile ends the look and removes the picture.
 */
export async function takeLook(
  target: LookTarget,
  never: (app: OnScreen) => boolean,
  now = clock.now()
): Promise<Look | NoLook> {
  sweep(now);
  const place = 'pid' in target ? { pid: target.pid } : { rect: target.rect };
  const before = await ask({ do: 'windows', ...place });
  if (before.ok !== true) return whyNot(before);
  const there = onScreen(before.windows);
  if (!there) return 'failed';
  if (there.some(never)) return 'blocked';
  const dir = mkdtempSync(join(tmpdir(), LOOK_DIR));
  const taken = join(dir, 'taken.png');
  const r = await ask({ do: 'pid' in target ? 'window' : 'region', ...place, out: taken });
  const origin = boxOf({ ...(r.origin as object), width: 0, height: 0 });
  const size = sizeOf(r.size);
  const pixels = sizeOf(r.pixels);
  const pictured = onScreen(r.windows);
  if (r.ok !== true || !origin || !size || !pixels || !pictured || pictured.some(never)) {
    rmSync(dir, { recursive: true, force: true });
    if (r.ok !== true) return whyNot(r);
    return pictured?.some(never) ? 'blocked' : 'failed';
  }
  const lines = (Array.isArray(r.lines) ? r.lines : []).flatMap((l: unknown) => {
    const o = (l ?? {}) as Record<string, unknown>;
    const box = boxOf(o.box);
    return typeof o.text === 'string' && o.text.trim() && box ? [{ text: o.text, box }] : [];
  });
  const look: Look = {
    id: randomUUID(),
    kind: r.kind === 'region' ? 'region' : 'window',
    origin: { x: origin.x, y: origin.y },
    size,
    pixels,
    lines,
    taken,
    dir,
    at: now
  };
  looks.set(look.id, look);
  // The limit is a timer set here, in the core, so no page and no later call has to enforce it.
  timers.set(
    look.id,
    clock.after(LOOK_MS, () => dropLook(look.id))
  );
  return look;
}

/**
 * The picture as it may be sent: each box in `cover` filled in, and no longer than
 * `SENT_LONG_SIDE`. Null when it could not be made, so nothing uncovered is ever sent in its place.
 */
export async function finishLook(
  look: Look,
  cover: Box[]
): Promise<{ path: string; bytes: number } | null> {
  const out = join(look.dir, 'sent.png');
  const r = await ask({
    do: 'finish',
    path: look.taken,
    out,
    cover,
    strokes: look.strokes,
    longSide: SENT_LONG_SIDE
  });
  const sent = sizeOf(r.pixels);
  if (r.ok !== true || !sent) return null;
  look.sent = sent;
  // A stand-in writes no file; its size is then nothing.
  const bytes = existsSync(out) ? statSync(out).size : 0;
  return { path: out, bytes };
}
