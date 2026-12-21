import type { FeatureId } from '@uuli/platform';
import { breatherLine, NOT_NOTING } from '#lib/day/lines.ts';
import { NOW_LINE, nowSentence, type NowLine } from './views.ts';
import type { Words } from '#lib/platform.ts';
import type { WatchView } from '#lib/shell/watch.svelte.ts';

/** A read that fills the list: switched on, switched off, or not something this computer does. */
export type Read = 'on' | 'off' | 'not-here';

/**
 * What Home, Your list and the menu must know before they may say the user is clear. On the Mac,
 * Messages and the calendar are read from files only Full Disk Access opens. Built by `listReads`.
 */
export interface ListReads {
  /** The watcher is on and not on a breather (`collecting` in the watcher's state). */
  collecting: boolean;
  messages: Read;
  calendar: Read;
  /** Full Disk Access: granted, missing, or not something this computer asks for. */
  fullDisk: 'granted' | 'missing' | 'not-needed';
}

/** What the reads are worked out from, as Home and the menu each have it. */
export interface ReadSources {
  /** The Messages and Calendar switches as the user set them. */
  switches: { messages: boolean; calendar: boolean };
  /** The watcher is on and not on a breather. */
  collecting: boolean;
  /** Whether this computer does a feature, from the platform's `capabilities()`. */
  can: (id: FeatureId) => boolean;
  /** Whether Full Disk Access is granted, or null until read. Used only where `can` asks for it. */
  diskGranted: boolean | null;
}

/**
 * The reads that fill the list, or null until Full Disk Access is read where it is needed. A read
 * this computer cannot do is 'not-here', never 'off', so nothing names a switch the user lacks.
 */
export function listReads(s: ReadSources): ListReads | null {
  const needsDisk = s.can('full-disk-access');
  if (needsDisk && s.diskGranted === null) return null;
  const read = (id: 'messages' | 'calendar'): Read =>
    !s.can(id) ? 'not-here' : s.switches[id] ? 'on' : 'off';
  return {
    collecting: s.collecting,
    messages: read('messages'),
    calendar: read('calendar'),
    fullDisk: !needsDisk ? 'not-needed' : s.diskGranted ? 'granted' : 'missing'
  };
}

/** What the user can do about a read that is off: turn its switch on in Settings, or grant access. */
export type ReadFix = 'switch' | 'full-disk';

/** Home's and Your list's line when a read is off: one sentence naming it, and the words of its fix. */
export interface NotReading {
  text: string;
  fix: ReadFix;
  action: string;
}

/**
 * Why an empty list may not mean the user is clear, or null when every read the user can turn on
 * here is on. A read turned on that Full Disk Access blocks comes before a switch that is off. The
 * watcher is not named here: Home says its own lines for it.
 */
export function notReading(r: ListReads, w: Words): NotReading | null {
  const names = (state: Read) =>
    [r.messages === state && w.chats.named, r.calendar === state && 'your calendar']
      .filter(Boolean)
      .join(' or ');
  if (r.fullDisk === 'missing' && (r.messages === 'on' || r.calendar === 'on'))
    return {
      text: `Uuli can't read ${names('on')} without Full Disk Access.`,
      fix: 'full-disk',
      action: `Open ${w.settingsApp}`
    };
  const off = [r.messages, r.calendar].filter((read) => read === 'off').length;
  if (off)
    return {
      text: `Uuli isn't reading ${names('off')}, so your list may be missing things.`,
      fix: 'switch',
      action: off === 2 ? 'Turn them on' : 'Turn it on'
    };
  return null;
}

/**
 * Whether Uuli may say nothing needs the user, on Home and in the menu bar: only while the watcher
 * is collecting and `notReading` finds no read off. False until the reads are known.
 */
export function seesAll(r: ListReads | null, w: Words): boolean {
  return !!r && r.collecting && notReading(r, w) === null;
}

/** Home's answer line. Until `seesAll` holds it speaks only of what Uuli can see. */
export function answerLine(
  line: NowLine,
  reads: ListReads | null,
  w: Words,
  now: Date,
  timeZone?: string
): string {
  const said = nowSentence(line, now, timeZone);
  return said === NOW_LINE.nothing && !seesAll(reads, w) ? NOW_LINE.unseen : said;
}

/** What Your list says when nothing is waiting on the user: its title and the line under it. */
export interface WaitingEmpty {
  /** True only when Uuli sees every read (`seesAll`), so the title may say nothing is waiting. */
  seen: boolean;
  title: string;
  line: string;
  /** The read that is off and its fix, when that is why Uuli cannot see everything. */
  gap: NotReading | null;
}

/**
 * Your list's empty Waiting on you, or null until the watch view and Full Disk Access are known.
 * "Nothing is waiting" only when `seesAll` holds; otherwise the watcher off, then a breather, then
 * the read that is off, in the order Home's header says them.
 */
export function waitingEmpty(
  view: WatchView | null,
  can: (id: FeatureId) => boolean,
  diskGranted: boolean | null,
  w: Words
): WaitingEmpty | null {
  if (!view) return null;
  const reads = listReads({
    switches: { messages: view.messages, calendar: view.calendar },
    collecting: view.collecting,
    can,
    diskGranted
  });
  if (!reads) return null;
  if (seesAll(reads, w))
    return {
      seen: true,
      title: 'Nothing is waiting on you.',
      line: 'New asks from your messages land here as they arrive.',
      gap: null
    };
  const title = "Uuli can't see everything yet.";
  if (!view.on) return { seen: false, title, line: NOT_NOTING, gap: null };
  // On and not collecting is a breather; while collecting, `seesAll` failing means a read is off.
  const gap = reads.collecting ? notReading(reads, w) : null;
  return gap
    ? { seen: false, title, line: gap.text, gap }
    : { seen: false, title, line: breatherLine(view.pausedUntil), gap: null };
}
