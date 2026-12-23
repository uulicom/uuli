// The app in front (lsappinfo) and its window title (System Events, needs Accessibility; only with
// "Note window titles" on), looked at every `FRONT_MS`. A stretch of `MIN_SPAN_MS` or more becomes
// one focus event and one window event per title, so the door guards each title. Lock screen,
// screen saver and `IDLE_AWAY_MS` idle are time away, unless the front app holds the display awake.
// Off the Mac both come from the platform. A stretch covers only time Uuli saw
// (`docs/decisions/2026-11-27_app-time-counts-only-what-uuli-saw.md`).
import type { AccessChoice, Processor, Source, SourceContext, UuliEvent } from '@uuli/contract';
import { isAway, isBrowserBundle, runFile } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import {
  frontApp as platformFrontApp,
  frontWindowTitle,
  isUnavailable,
  os,
  windowsIdleMs
} from '@uuli/platform';
import type { DayKind } from '../processors/moments.ts';
import type { CoreProcessor } from '../processors/run.ts';
import { collecting, watchState } from '../watch/state.ts';
import { readSource } from './read.ts';
import { pageTitlesOn } from './visits.ts';

const SOURCE_ID = 'apps.front';
/** How often the app in front is looked at. */
export const FRONT_MS = 20_000;
/** The shortest stretch kept: one look, so short hops between apps stay in the order of moves. */
export const MIN_SPAN_MS = 15_000;
/** No key or pointer for this long and the computer counts as away. */
export const IDLE_AWAY_MS = 5 * 60_000;
/** A gap between looks longer than this was not observed (sleep, nap, lid), so it is not use. */
const SLEPT_MS = 2 * FRONT_MS;

/** One stretch in an app, and how long each window title was in front during it. */
interface FrontSpan {
  app: string;
  since: number;
  /** When a look last saw this app in front. */
  last: number;
  /** The last look counted only because the app held the display awake, or null if none was. */
  awake: number | null;
  titles: Map<string, number>;
  /** Linux can learn that the last few samples were idle. Hold those apart until then. */
  recent?: { title: string; at: number }[];
}

function clearTitles(span: FrontSpan) {
  span.titles?.clear();
  span.recent = undefined;
}

function addTitle(span: FrontSpan, title: string, now: number) {
  if (os === 'linux') {
    const recent = (span.recent ??= []);
    recent.push({ title, at: now });
    while (recent[0] && recent[0].at + FRONT_MS <= now - IDLE_AWAY_MS) {
      const first = recent.shift()!;
      span.titles.set(first.title, (span.titles.get(first.title) ?? 0) + FRONT_MS / 1000);
    }
  } else {
    span.titles.set(title, (span.titles.get(title) ?? 0) + FRONT_MS / 1000);
  }
}

function endedTitles(span: FrontSpan, end: number): [string, number][] {
  if (!span.recent) return [...span.titles];
  // A delayed desktop response can put the end before the last sample.
  // Trim each title independently so an idle window never gets the time.
  const times = new Map(span.titles);
  for (const { title, at } of span.recent) {
    if (at >= end) continue;
    times.set(title, (times.get(title) ?? 0) + Math.min(FRONT_MS, end - at) / 1000);
  }
  return [...times];
}

/** A stretch that ended, waiting for the source to log it: seconds per title, in order seen. */
interface EndedSpan {
  app: string;
  since: number;
  end: number;
  titles: [string, number][];
}

// On `globalThis`, so a `vite dev` reload keeps the current stretch and any not yet logged.
const g = globalThis as unknown as {
  uuliFront?: FrontSpan | null;
  uuliFrontVersion?: symbol;
  uuliFrontEnded?: EndedSpan[];
};

/** End the stretch now. A short breather can fit entirely between two looks. */
export function stopFront() {
  g.uuliFront = null;
  g.uuliFrontVersion = Symbol();
}

/** Drop unsaved activity covered by a revoked permission, including late desktop replies. */
export function discardFront(scope: 'all' | 'titles' | 'browser-titles' = 'all'): void {
  g.uuliFrontVersion = Symbol();
  if (scope === 'all') {
    g.uuliFront = null;
    g.uuliFrontEnded = [];
    return;
  }
  const remove = (app: string) => scope === 'titles' || looksLikeBrowser(app);
  if (g.uuliFront && remove(g.uuliFront.app)) clearTitles(g.uuliFront);
  for (const span of g.uuliFrontEnded ?? []) if (remove(span.app)) span.titles = [];
}

/** The app in front: the name lsappinfo gives it, and its bundle id and pid when it has them. */
interface Front {
  name: string;
  /** Linux compares the unmodified identity on a second look, before asking for a title. */
  identity?: string;
  bundle: string | null;
  pid: number | null;
}

// Keep the application name stable between X11 (WM_CLASS) and Wayland
// (accessibility name). Don't infer a friendly name from a window title.
export function linuxAppLabel(identity: string): string {
  const aliases: Record<string, string> = {
    'org.gnome.nautilus': 'Files',
    nautilus: 'Files',
    'org.gnome.texteditor': 'Text Editor',
    'gnome-text-editor': 'Text Editor',
    'org.gnome.calculator': 'Calculator',
    'gnome-calculator': 'Calculator',
    'org.gnome.ptyxis': 'Ptyxis',
    'org.gnome.console': 'Console',
    'org.gnome.terminal': 'Terminal',
    'gnome-terminal-server': 'Terminal',
    'org.mozilla.firefox': 'Firefox',
    firefox: 'Firefox',
    'firefox-esr': 'Firefox',
    'google-chrome': 'Google Chrome',
    chromium: 'Chromium',
    uuli: 'Uuli'
  };
  const key = identity.toLowerCase();
  return Object.hasOwn(aliases, key) ? aliases[key] : identity;
}

async function frontApp(exec: typeof runFile, onIdle: (ms: number) => void): Promise<Front | null> {
  if (os !== 'darwin') {
    // No bundle id or pid off the Mac: the name is what the system gives.
    const name = await platformFrontApp(onIdle);
    if (isUnavailable(name) || !name || isAway(name)) return null;
    return os === 'linux'
      ? { identity: name, name: linuxAppLabel(name), bundle: null, pid: null }
      : { name, bundle: null, pid: null };
  }
  const asn = await exec('/usr/bin/lsappinfo', ['front'], { timeoutMs: 3_000 });
  if (!asn.ok || !asn.stdout.trim()) return null;
  const info = await exec(
    '/usr/bin/lsappinfo',
    ['info', '-only', 'name,bundleID,pid', asn.stdout.trim()],
    { timeoutMs: 3_000 }
  );
  // "\u200eWhatsApp" is "WhatsApp"; the lock screen and the screen saver are time away.
  const name = /"(?:LSDisplayName|name)"\s*=\s*"([^"]+)"/
    .exec(info.stdout)?.[1]
    ?.replace(/[\u200e\u200f\u200b]/g, '')
    .trim();
  if (!name || isAway(name)) return null;
  const pid = /"pid"\s*=\s*(\d+)/.exec(info.stdout)?.[1];
  return {
    name,
    bundle: /"CFBundleIdentifier"\s*=\s*"([^"]+)"/.exec(info.stdout)?.[1] ?? null,
    pid: pid ? Number(pid) : null
  };
}

/** Time since input. When Windows cannot measure it, give the app no unattended time. */
async function idleMs(exec: typeof runFile): Promise<number> {
  if (os === 'win32') return (await windowsIdleMs()) ?? Infinity;
  if (os !== 'darwin') return 0;
  const r = await exec(
    '/usr/sbin/ioreg',
    ['-c', 'IOHIDSystem', '-r', '-d', '1', '-k', 'HIDIdleTime'],
    {
      timeoutMs: 3_000
    }
  );
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(r.ok ? r.stdout : '');
  return m ? Number(m[1]) / 1e6 : 0;
}

/** Where a stretch ends at `now`: `now` while looks keep coming, else one look after the last. */
function stretchEnd(cur: Pick<FrontSpan, 'last'>, now: number): number {
  return now - cur.last > SLEPT_MS ? cur.last + FRONT_MS : now;
}

/** The stretch in front right now, not yet logged, while collecting, and where it ends at `now`. */
export function currentFront(now = Date.now()): { app: string; since: number; end: number } | null {
  const cur = g.uuliFront;
  return cur ? { app: cur.app, since: cur.since, end: stretchEnd(cur, now) } : null;
}

/**
 * A `pmset -g assertions` line for a display-on assertion and its pid, e.g. `pid 53426(App):
 * [0x...] 56:24:04 PreventUserIdleDisplaySleep named: ...`. The hours run past 24.
 */
const DISPLAY_AWAKE =
  /^\s*pid (\d+)\(.*?\): \[[^\]]*\] \d+:\d{2}:\d{2} (?:PreventUserIdleDisplaySleep|NoDisplaySleepAssertion)\b/gm;

/** Whether the front app's own pid holds the display awake (a video, a call), so idle is use. */
async function keepsDisplayAwake(front: Front, exec: typeof runFile): Promise<boolean> {
  if (front.pid === null) return false;
  const r = await exec('/usr/bin/pmset', ['-g', 'assertions'], { timeoutMs: 3_000 });
  if (!r.ok) return false;
  for (const m of r.stdout.matchAll(DISPLAY_AWAKE)) if (Number(m[1]) === front.pid) return true;
  return false;
}

/**
 * Reads the title of the process lsappinfo named, by pid, never "the frontmost process", which can
 * change between reads. Pid and bundle id are arguments, never pasted into the script. Prints one
 * line: `ok<TAB>id<TAB>title` (frontmost before and after the read), `notfront`, `gone` or
 * `nowindow`.
 */
const TITLE_SCRIPT = `function run(argv) {
  const pid = Number(argv[0]);
  const found = Application('System Events').processes.whose({ unixId: pid });
  if (found.length === 0) return 'gone';
  const p = found[0];
  let id = '';
  try { id = p.bundleIdentifier() || ''; } catch (e) { return 'gone'; }
  if (id !== argv[1]) return 'gone';
  if (!p.frontmost()) return 'notfront';
  let title = '';
  try { title = p.windows[0].name() || ''; } catch (e) { return 'nowindow'; }
  if (!p.frontmost()) return 'notfront';
  return 'ok\\t' + id + '\\t' + title;
}`;

/**
 * The front window's title. Not read for a browser with "Searches and pages" off (its title is the
 * page), nor for an app without a bundle id or pid (it could not be tied). Null without
 * Accessibility.
 */
async function frontTitle(
  front: Front,
  access: AccessChoice | null,
  exec: typeof runFile,
  titlesAllowed: boolean
): Promise<string | null> {
  if (os !== 'darwin') {
    // Off the Mac a browser is told by its name, having no bundle id.
    if (os === 'linux' && !titlesAllowed) return null;
    if (
      (!pageTitlesOn(access) || (os === 'linux' && access?.sources?.browser !== true)) &&
      looksLikeBrowser(front.name)
    )
      return null;
    const title = await frontWindowTitle({
      allowedOnWindows: os === 'win32' && titlesAllowed,
      ...(os === 'linux' ? { allowedOnLinux: titlesAllowed } : {}),
      expectedApp: os === 'linux' ? front.identity : front.name,
      pages: access?.sources?.browser !== false && pageTitlesOn(access)
    });
    return isUnavailable(title) || !title ? null : title.slice(0, 200);
  }
  const { bundle, pid } = front;
  if (!bundle || pid === null || (isBrowserBundle(bundle) && !pageTitlesOn(access))) return null;
  const r = await exec(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', TITLE_SCRIPT, String(pid), bundle],
    { timeoutMs: 3_000 }
  );
  if (!r.ok) return null;
  // The script already checks the bundle id; checking again guards a script bug and is testable.
  const line = /^ok\t([^\t\n]*)\t([\s\S]*)$/.exec(r.stdout.replace(/\n$/, ''));
  if (!line || line[1] !== bundle) return null;
  const t = line[2].trim().replace(/\s+/g, ' ');
  return t && t !== 'missing value' ? t.slice(0, 200) : null;
}

/** A browser by the name the system gives its window's program, off the Mac. */
function looksLikeBrowser(name: string): boolean {
  return (
    isBrowserBundle(name) ||
    /\b(edge|chrome|chromium|brave|firefox|opera|vivaldi|arc|safari|browser|waterfox|librewolf|zen|epiphany|falkon|midori|konqueror|thorium|floorp|qutebrowser|tor-browser|web)\b/i.test(
      name
    )
  );
}

/**
 * One look at the app in front. A stretch of `MIN_SPAN_MS` or more that ends is logged and
 * processed at once, not at the next sweep. `exec` is for tests: it fakes the commands' output.
 */
export async function sampleFront(
  exec = runFile,
  processors?: (Processor | CoreProcessor)[]
): Promise<void> {
  // A pause may arrive while the window manager or a processor is answering.
  const version = g.uuliFrontVersion;
  const stopped = () => version !== g.uuliFrontVersion;
  const s = await watchState();
  if (stopped()) return;
  if (!collecting(s)) {
    g.uuliFront = null;
    return;
  }
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (stopped()) return;
  if (os === 'linux' && access?.sources?.apps !== true) {
    discardFront();
    return;
  }
  if (access?.sources?.apps === false) {
    g.uuliFront = null;
    return;
  }
  // The app first: idle is away unless that app holds the display awake.
  let reportedIdle = 0;
  const seen = await frontApp(exec, (ms) => (reportedIdle = ms));
  const idle = os === 'linux' ? reportedIdle : await idleMs(exec);
  const held = seen !== null && idle >= IDLE_AWAY_MS && (await keepsDisplayAwake(seen, exec));
  if (stopped()) return;
  const front = idle < IDLE_AWAY_MS || held ? seen : null;
  const now = Date.now();
  if (stopped()) return;
  const cur = g.uuliFront as FrontSpan | null | undefined;
  // A stretch kept across a dev reload from older code may lack these fields.
  if (cur && !cur.titles) cur.titles = new Map();
  if (
    os === 'linux' &&
    cur &&
    (!s.titles ||
      (looksLikeBrowser(cur.app) && (!pageTitlesOn(access) || !access?.sources?.browser)))
  ) {
    clearTitles(cur);
  }
  if (cur && cur.last === undefined) [cur.last, cur.awake] = [cur.since, null];
  // The same app, with no gap Uuli did not see: the stretch goes on.
  if (cur && front && cur.app === front.name && now - cur.last <= SLEPT_MS) {
    cur.last = now;
    if (held) cur.awake = now;
    const title = await frontTitle(front, access, exec, s.titles === true);
    if (stopped()) return;
    if (title) addTitle(cur, title, now);
    return;
  }
  if (cur) {
    // Another app or an unseen gap ends it at `stretchEnd`. Gone idle: at the later of the last
    // input and the last display-awake look, never past `stretchEnd`.
    const end = front
      ? stretchEnd(cur, now)
      : Math.min(stretchEnd(cur, now), Math.max(cur.since, now - idle, cur.awake ?? cur.since));
    if (end - cur.since >= MIN_SPAN_MS) {
      (g.uuliFrontEnded ??= []).push({
        app: cur.app,
        since: cur.since,
        end,
        titles: endedTitles(cur, end)
      });
      // `now` is `Date.now()`, never `new Date()`: the front tests mock `Date.now`.
      await readSource(frontSource, {
        now: new Date(now),
        // Loaded here: a static import closes a cycle through the processors back to this file.
        processors: processors ?? (await import('../processors/index.ts')).PROCESSORS
      });
    }
  }
  if (stopped()) return;
  if (!front) {
    g.uuliFront = null;
    return;
  }
  const title = await frontTitle(front, access, exec, s.titles === true);
  if (stopped()) return;
  g.uuliFront = {
    app: front.name,
    since: now,
    last: now,
    awake: held ? now : null,
    titles: new Map()
  };
  if (title) addTitle(g.uuliFront, title, now);
}

/** A stretch's events: one focus event for the app, then one window event per title. */
function spanEvents(span: EndedSpan, seen: string): UuliEvent[] {
  const at = new Date(span.since).toISOString();
  const id = `${SOURCE_ID}:${span.since}` as const;
  const base = { at, seen, source: SOURCE_ID, handles: [] };
  return [
    {
      ...base,
      id,
      kind: 'focus' satisfies DayKind,
      body: { app: span.app, minutes: (span.end - span.since) / 60_000 }
    },
    ...span.titles.map(([title, seconds], n) => ({
      ...base,
      id: `${id}:${n}` as const,
      kind: 'window' satisfies DayKind,
      body: { app: span.app, title, minutes: seconds / 60 }
    }))
  ];
}

/**
 * Logs the stretches `sampleFront` ended since the last read, each once; a failed read loses them.
 */
export const frontSource = {
  id: SOURCE_ID,
  reads: 'Which app is in front, and its window title where you allowed it',
  runs: 'live',
  async *read(ctx: SourceContext): AsyncIterable<UuliEvent> {
    const ended = g.uuliFrontEnded ?? [];
    g.uuliFrontEnded = [];
    const seen = ctx.now.toISOString();
    for (const span of ended) yield* spanEvents(span, seen);
  }
} satisfies Source;
