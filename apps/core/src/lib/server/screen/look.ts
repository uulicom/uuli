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
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isSandboxed } from '@uuli/platform';
import { pictureStrokes, type Box, type Shot, type Strokes } from '#lib/screen/geometry.ts';
import { desktopDev, isScratchCopy } from '../homes.ts';

/** One line of words read in a picture, and where it is, in the picture's own pixels. */
export interface ScreenLine {
  text: string;
  box: Box;
}

/** A picture taken and read, waiting for its answer. */
export interface Look extends Shot {
  hudPixels?: Buffer;
  // Local comparison only. Never include this in the picture sent to the AI.
  window?: { pid: number; id: number };
  strokes?: Strokes;
  /** Reuse exactly the same redactions for the user's attachment preview. */
  cover?: Box[];
  id: string;
  skippedText?: boolean;
  lines: ScreenLine[];
  /** The picture as taken. Never sent: `finishLook` makes the one that is. */
  taken: string;
  /** Its folder, removed with it. */
  dir: string;
  at: number;
}

/** What a look is of: the front window of a process, or a region in points. */
export type LookTarget = { pid: number; windowID?: number; bounds?: Box } | { rect: Box };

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
// Vision can spend over 20 seconds compiling shaders on the first full-resolution
// picture. Keep the shorter deadline for permission checks and other operations.
export function screenHelperTimeout(operation: unknown) {
  return operation === 'window' || operation === 'region' || operation === 'warm' ? 45_000 : 20_000;
}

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
export async function startEditor(timeout = 180_000) {
  if (isSandboxed() || isScratchCopy()) return null;
  const bin = await screenHelper();
  if (!bin) return null;
  return execFile(bin, [], { timeout, maxBuffer: 8 << 20 });
}

/** A single request on stdin, with one answer. */
function runHelper(bin: string, req: Answer, signal?: AbortSignal): Promise<Answer> {
  return new Promise((done) => {
    const timeout = screenHelperTimeout(req.do);
    const child = execFile(bin, [], { timeout, signal, maxBuffer: 8 << 20 }, (err, stdout) => {
      try {
        done(JSON.parse(String(stdout).trim()) as Answer);
      } catch {
        done({ ok: false, why: 'failed', detail: err ? String(err.message) : 'no answer' });
      }
    });
    child.stdin?.end(JSON.stringify(req));
  });
}

// One background attempt per core process. A real capture takes priority even
// when the helper is still being located. Never wait for warmup in the Ask path.
export function visionWarmup() {
  let used = false;
  let active: AbortController | undefined;
  function stop() {
    active?.abort();
  }
  return {
    stop,
    capture() {
      used = true;
      stop();
    },
    async start(run: (signal: AbortSignal) => Promise<Answer>) {
      if (used) return;
      used = true;
      const job = new AbortController();
      active = job;
      try {
        const result = await run(job.signal);
        if (job.signal.aborted || result.skipped) return 'skipped';
        return result.ok === true ? 'ready' : 'failed';
      } catch {
        return job.signal.aborted ? 'skipped' : 'failed';
      } finally {
        active = undefined;
      }
    }
  };
}

const vision = visionWarmup();
export const stopVisionWarmup = vision.stop;

export async function prepareVision() {
  if (process.platform !== 'darwin' || isSandboxed() || isScratchCopy() || standIn) return;
  return vision.start(async (signal) => {
    const bin = await screenHelper();
    if (!bin || signal.aborted) return { skipped: true };
    return runHelper(bin, { do: 'warm' }, signal);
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

// A claimed look stays off its timer during the call. End it or put it back on deferral.
export function claimLook(id: string, now = clock.now()): Look | null {
  const look = getLook(id, now);
  if (!look) return null;
  looks.delete(id);
  clock.cancel(timers.get(id));
  timers.delete(id);
  return look;
}

// Return the original captures only for the next step of this ask. Never extend their lifetime.
export function deferLooks(claimed: Look[]): boolean {
  const now = clock.now();
  if (
    looks.size + claimed.length > MOST_LOOKS ||
    claimed.some((look) => now - look.at >= LOOK_MS || looks.has(look.id))
  )
    return false;
  for (const look of claimed) waitForAsk(look, LOOK_MS - (now - look.at));
  return true;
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

interface Target extends OnScreen {
  identity?: string;
  pid: number;
  windowID: number;
  bounds: Box;
  ordinary: boolean;
}

function targetOf(value: unknown): Target | null {
  const row = (value ?? {}) as Answer;
  const bounds = boxOf(row.bounds);
  if (
    !bounds ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    !Number.isSafeInteger(row.pid) ||
    !Number.isSafeInteger(row.windowID) ||
    typeof row.ordinary !== 'boolean' ||
    typeof row.bundle !== 'string' ||
    typeof row.app !== 'string'
  )
    return null;
  return {
    bounds,
    ...(typeof row.identity === 'string' && /^[0-9a-f]{64}$/.test(row.identity)
      ? { identity: row.identity }
      : {}),
    pid: Number(row.pid),
    windowID: Number(row.windowID),
    ordinary: row.ordinary,
    bundle: row.bundle,
    app: row.app
  };
}

// Resolve a single app without looking at any window contents.
export async function chatTarget(name: string) {
  const { targets } = await ask({ do: 'targets', chatIdentity: name });
  if (!Array.isArray(targets)) return;
  const matches = targets
    .map(targetOf)
    .filter(
      (t): t is Target =>
        !!t?.ordinary &&
        !!t.bundle &&
        t.pid > 0 &&
        (t.app.toLowerCase() === name.toLowerCase() || t.bundle === name)
    );
  if (new Set(matches.map((t) => t.pid)).size === 1) return matches[0];
}

// Split sparse strokes at window edges. A background window gets only the parts
// that are actually visible, even if a stroke leaves it and comes back.
function hitWindows(targets: Target[], marks: unknown[], never: (app: OnScreen) => boolean) {
  const hits = new Map<Target, Strokes>();

  const inside = (b: Box, x: number, y: number) =>
    x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height;
  for (const path of marks.slice(0, 32)) {
    if (!Array.isArray(path)) continue;
    let prev: [number, number] | undefined;
    let last: Target | undefined;
    let stroke: Strokes[number] = [];
    for (const point of path.slice(0, 1024)) {
      if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))
        return 'failed';
      const [x, y] = point;
      const [a, b] = prev ?? [x, y];
      const dx = x - a,
        dy = y - b;
      const cuts = [0, 1];
      for (const { bounds: r } of targets) {
        if (dx) cuts.push((r.x - a) / dx, (r.x + r.width - a) / dx);
        if (dy) cuts.push((r.y - b) / dy, (r.y + r.height - b) / dy);
      }
      const steps = [...new Set(cuts.filter((t) => t >= 0 && t <= 1))].sort((l, r) => l - r);
      for (let i = 1; i < steps.length; i++) {
        const lo = steps[i - 1],
          hi = steps[i];
        if (hi === lo) continue;
        const t = (lo + hi) / 2;
        const owners = targets.filter((w) => inside(w.bounds, a + t * dx, b + t * dy));
        if (owners.some(never)) return 'blocked';
        const owner = owners[0]?.ordinary ? owners[0] : undefined;
        if (owner && owner !== last) {
          const paths = hits.get(owner) ?? [];
          stroke = [[a + lo * dx, b + lo * dy]];
          paths.push(stroke);
          hits.set(owner, paths);
        }
        if (owner && (dx || dy)) {
          // Don't add vertices for unrelated window edges.
          const u = steps[i + 1];
          if (
            hi === 1 ||
            u === undefined ||
            targets.find((w) =>
              inside(w.bounds, a + ((hi + u) * dx) / 2, b + ((hi + u) * dy) / 2)
            ) !== owner
          )
            stroke.push([a + hi * dx, b + hi * dy]);
        }
        last = owner;
      }
      prev = [x, y];
    }
  }
  return hits;
}

export async function markedWindows(
  marks: unknown[],
  never: (app: OnScreen) => boolean,
  limit: number,
  rect?: Box,
  mask = true
): Promise<Look[] | NoLook | 'outside' | 'limit'> {
  async function resolveMarks(): Promise<Map<Target, Strokes> | NoLook> {
    const r = await ask({ do: 'targets' });
    if (r.ok !== true) return whyNot(r);
    if (!Array.isArray(r.targets)) return 'failed';
    const targets: Target[] = [];
    for (const row of r.targets) {
      const target = targetOf(row);
      if (!target) return 'failed';
      targets.push(target);
    }
    return hitWindows(targets, marks, never);
  }
  const hits = await resolveMarks();
  if (typeof hits === 'string') return hits;
  if (!hits.size) return 'outside';
  if (hits.size > limit) return 'limit';
  const check = async () => {
    if (!rect) return;
    const answer = await ask({ do: 'windows', rect });
    const apps = onScreen(answer.windows);
    if (answer.ok !== true || !apps) return 'failed';
    if (apps.some(never)) return 'blocked';
  };
  const pending: Look[] = [];
  let complete = false;
  try {
    const before = await check();
    if (before) return before;
    for (const [{ pid, windowID, bounds }, paths] of hits) {
      const got = await takeLook({ pid, windowID, bounds }, never, undefined, mask);
      if (typeof got === 'string') return got;
      pending.push(got);
      if (
        got.origin.x !== bounds.x ||
        got.origin.y !== bounds.y ||
        got.size.width !== bounds.width ||
        got.size.height !== bounds.height
      )
        return 'no-window';
      got.strokes = pictureStrokes(got, paths);
      if (!got.strokes.length) return 'outside';
    }
    // A window may have moved, or another one may now cover a mark.
    const now = await resolveMarks();
    if (typeof now === 'string') return now;
    const same = [...now];
    if (
      same.length !== hits.size ||
      [...hits].some(([target, paths], i) => {
        const [other, current] = same[i];
        return (
          target.pid !== other.pid ||
          target.windowID !== other.windowID ||
          JSON.stringify(target.bounds) !== JSON.stringify(other.bounds) ||
          JSON.stringify(paths) !== JSON.stringify(current)
        );
      })
    )
      return 'no-window';
    const after = await check();
    if (after) return after;
    complete = true;
    return pending;
  } finally {
    if (!complete) for (const shot of pending) dropLook(shot.id);
  }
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
  now = clock.now(),
  mask = true
): Promise<Look | NoLook> {
  sweep(now);
  if (mask) vision.capture();
  const place = target;
  const before = await ask({ do: 'windows', ...place });
  if (before.ok !== true) return whyNot(before);
  const there = onScreen(before.windows);
  if (!there) return 'failed';
  if (there.some(never)) return 'blocked';
  const dir = mkdtempSync(join(tmpdir(), LOOK_DIR));
  const taken = join(dir, 'taken.png');
  const r = await ask({
    do: 'pid' in target ? 'window' : 'region',
    ...place,
    out: taken,
    ...(mask ? {} : { skipText: true })
  });
  const origin = boxOf({ ...(r.origin as object), width: 0, height: 0 });
  const size = sizeOf(r.size);
  const pixels = sizeOf(r.pixels);
  const pictured = onScreen(r.windows);
  if (r.ok !== true || !origin || !size || !pixels || !pictured || pictured.some(never)) {
    rmSync(dir, { recursive: true, force: true });
    if (r.ok !== true) return whyNot(r);
    return pictured?.some(never) ? 'blocked' : 'failed';
  }
  const lines = (mask && Array.isArray(r.lines) ? r.lines : []).flatMap((l: unknown) => {
    const o = (l ?? {}) as Record<string, unknown>;
    const box = boxOf(o.box);
    return typeof o.text === 'string' && o.text.trim() && box ? [{ text: o.text, box }] : [];
  });
  const look: Look = {
    id: randomUUID(),
    ...('pid' in target && typeof r.windowID === 'number' && r.windowID > 0
      ? { window: { pid: target.pid, id: r.windowID } }
      : {}),
    kind: r.kind === 'region' ? 'region' : 'window',
    origin: { x: origin.x, y: origin.y },
    size,
    pixels,
    lines,
    skippedText: !mask,
    taken,
    dir,
    at: now
  };
  waitForAsk(look, LOOK_MS);
  return look;
}

// Native HUD previews live in the webview. Register only on explicit Ask.
// No raw pixels go to disk, and only the prepared result can become a picture.
export async function hudLook(
  picture: unknown,
  marks: unknown,
  signal: AbortSignal,
  slot = 0,
  mask = true
) {
  if (!['win32', 'linux'].includes(process.platform) || isSandboxed() || isScratchCopy()) return;
  const { width, height, rgba } = (picture ?? {}) as Record<string, unknown>;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    typeof rgba !== 'string' ||
    rgba.length > 14_000_000
  )
    return;
  const data = Buffer.from(rgba, 'base64');
  const { windowPng, readWindow } = await import('./hud-picture.ts');
  const at = clock.now();
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 1568) ||
    data.length !== width * height * 4
  )
    return;
  const lines = mask ? await readWindow(windowPng(data, width, height), width, height) : [];
  if (signal.aborted || clock.now() - at >= LOOK_MS) return;
  sweep(clock.now());
  const look: Look = {
    kind: 'window',
    id: randomUUID(),
    at,
    dir: mkdtempSync(join(tmpdir(), LOOK_DIR)),
    taken: '',
    hudPixels: data,
    skippedText: !mask,
    origin: { x: 0, y: 0 },
    size: { width, height },
    pixels: { width, height },
    lines
  };
  look.strokes = pictureStrokes(look, marks);
  // The model returns picture indices. Use distinct, local-only origins when
  // projecting them so identical window sizes never alias during replay.
  look.origin.x = slot * 2048;
  waitForAsk(look, LOOK_MS - (clock.now() - at));
  return look.id;
}

function waitForAsk(look: Look, remaining: number) {
  looks.set(look.id, look);
  timers.set(
    look.id,
    clock.after(remaining, () => dropLook(look.id))
  );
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
  if (look.hudPixels) {
    const { windowPng } = await import('./hud-picture.ts');
    const { width, height } = look.pixels;
    const masked = windowPng(look.hudPixels, width, height, look.strokes, cover);
    await writeFile(out, masked, { mode: 0o600, flag: 'wx' });
    look.sent = look.pixels;
    look.cover = cover;
    return { path: out, bytes: masked.length };
  }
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
  look.cover = cover;
  // A stand-in writes no file; its size is then nothing.
  const bytes = existsSync(out) ? statSync(out).size : 0;
  return { path: out, bytes };
}

/** Only the selected pixels may reach the pill. No file path or full-screen fallback. */
export async function cropLook(look: Look, crop: Box): Promise<string | null> {
  if (!look.cover || !look.sent) return null;
  const out = join(look.dir, 'attachment.png');
  const r = await ask({
    do: 'crop',
    path: look.taken,
    out,
    crop,
    cover: look.cover,
    longSide: SENT_LONG_SIDE
  });
  if (r.ok !== true || !sizeOf(r.pixels)) return null;
  const bytes = await readFile(out);
  if (
    bytes.length > 6 * 1024 * 1024 ||
    !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    return null;
  return bytes.toString('base64');
}
