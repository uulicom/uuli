// The day's moments: what happened on the Mac, one row per thing. The one writer of the `moments`
// table, while the watcher collects. The door has already guarded each event.
import { DAY_MS, type JsonValue, type UuliEvent } from '@uuli/contract';
import { memory, type LoggedEvent } from '@uuli/memory';
import { os } from '@uuli/platform';
import { excerpt } from '../watch/excerpt.ts';
import { calendarEvent } from '../sources/calendar.ts';
import { THEIR_WORDS_DAYS } from '../retention.ts';
import { readBeforeUpdate } from '../sources/floors.ts';
import { messageOf } from '../sources/messages.ts';
import { collecting, watchState, type WatchState } from '../watch/state.ts';
import type { CoreProcessor } from './run.ts';
import { here } from '../words.ts';

/** Every event kind that becomes part of the day. Sources take their kind strings from here. */
export const DAY_KINDS = [
  'message',
  'alert',
  'visit',
  'file',
  'agent',
  'calendar-event',
  'focus',
  'window'
] as const;
export type DayKind = (typeof DAY_KINDS)[number];

/**
 * How far from now the day reaches for visits and calendar events (either side). Messages and
 * alerts reach `THEIR_WORDS_DAYS`, the one number for how long their words stay.
 */
const REACH = 2 * DAY_MS;
const THEIR_WORDS_REACH = THEIR_WORDS_DAYS * DAY_MS;

/** The watch state when the watcher is collecting at `now`, else null. */
export async function collectingState(now: Date): Promise<WatchState | null> {
  const s = await watchState();
  return collecting(s, now) ? s : null;
}

const str = (v: JsonValue | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

/** The id the event's own source gave it: `messages:imessage:7` is `imessage:7`. */
const nativeId = (e: UuliEvent): string => e.id.slice(e.id.indexOf(':') + 1);

interface MomentRow {
  id: string;
  at: string;
  source: string;
  app: string | null;
  kind: string;
  title: string;
  detail: string | null;
  who: string | null;
  conversation: string | null;
  fromMe: boolean;
  minutes: number | null;
}

/** One moment to write. `fresh`: a newer read replaces time, title and minutes; else first wins. */
interface Projected {
  row: MomentRow;
  fresh: boolean;
}

/** What one call's events share: the time, and each stretch's window titles by its focus id. */
interface Batch {
  now: Date;
  windows: Map<string, { title: string; minutes: number }[]>;
}

const BLANK = { who: null, conversation: null, fromMe: false, minutes: null };

const withinReach = (at: string, now: Date, reach: number) =>
  new Date(at).getTime() >= now.getTime() - reach;

function messageMoment(e: LoggedEvent, b: Batch): Projected | null {
  const m = messageOf(e);
  if (!m || !withinReach(m.at, b.now, THEIR_WORDS_REACH)) return null;
  const who = m.fromMe ? 'You' : (m.sender ?? m.conversationName ?? 'Someone');
  const where =
    m.conversationName && m.conversationName !== m.sender ? ` in ${m.conversationName}` : '';
  return {
    fresh: false,
    row: {
      id: m.id,
      at: m.at,
      source: m.app === 'Mail' ? 'mail' : 'messages',
      app: m.app,
      kind: e.kind,
      title: `${who}${m.fromMe && m.conversationName ? ` to ${m.conversationName}` : where}`,
      detail: excerpt(m.text, 2000),
      who: m.fromMe ? null : (m.sender ?? null),
      conversation: m.conversation,
      fromMe: m.fromMe,
      minutes: null
    }
  };
}

/** A stretch in one app, with its window titles, the longest first, at most six. */
function focusMoment(e: LoggedEvent, b: Batch): Projected | null {
  const app = str(e.body.app);
  const minutes = e.body.minutes;
  if (!app || typeof minutes !== 'number') return null;
  const titles = [...(b.windows.get(e.id) ?? [])]
    .sort((x, y) => y.minutes - x.minutes)
    .slice(0, 6)
    .map((w) => {
      const time = os === 'linux' && w.minutes < 1 ? '<1' : Math.max(1, Math.round(w.minutes));
      return `${w.title} (${time} min)`;
    });
  return {
    fresh: false,
    row: {
      ...BLANK,
      id: `focus:${nativeId(e)}`,
      at: e.at,
      source: 'apps',
      app,
      kind: 'focus',
      title: app,
      detail: titles.length ? titles.join(' · ') : null,
      minutes: Math.round(minutes * 10) / 10
    }
  };
}

/** How each kind of the day becomes a moment. A window joins its stretch's focus moment. */
const PROJECT: Record<DayKind, (e: LoggedEvent, b: Batch) => Projected | null> = {
  message: messageMoment,
  alert: messageMoment,
  visit: (e, b) => {
    const host = str(e.body.host);
    if (!host || !withinReach(e.at, b.now, REACH)) return null;
    return {
      fresh: false,
      row: {
        ...BLANK,
        id: `visit:${nativeId(e)}`,
        at: e.at,
        source: 'browser',
        app: str(e.body.browser) ?? null,
        kind: 'visit',
        title: ((str(e.body.title) ?? '').trim() || host).slice(0, 200),
        detail: host
      }
    };
  },
  // The path is the event's first handle, not its body: the door's secret check reads a body.
  file: (e) => {
    const name = str(e.body.name);
    const path = e.handles[0];
    if (!name || !path) return null;
    return {
      fresh: true,
      row: {
        ...BLANK,
        id: `file:${nativeId(e)}`,
        at: e.at,
        source: 'files',
        // The system's file manager: Finder on the Mac, File Explorer on Windows.
        app: here.fileManager,
        kind: 'file',
        title: name,
        detail: path
      }
    };
  },
  agent: (e) => {
    const project = str(e.body.project);
    if (!project) return null;
    return {
      fresh: true,
      row: {
        ...BLANK,
        id: `agent:${nativeId(e)}`,
        at: e.at,
        source: 'agents',
        app: 'Claude Code',
        kind: 'agent',
        title: `AI coding session in ${project}`,
        detail: project
      }
    };
  },
  'calendar-event': (e, b) => {
    const ev = calendarEvent(e);
    if (!ev || ev.cancelled) return null;
    const start = new Date(ev.start).getTime();
    if (Math.abs(start - b.now.getTime()) > REACH) return null;
    return {
      fresh: true,
      row: {
        ...BLANK,
        id: `cal:${ev.id}`,
        at: ev.start,
        source: 'calendar',
        app: 'Calendar',
        kind: 'event',
        title: ev.title,
        detail: [ev.calendar, ev.location].filter(Boolean).join(', ') || null,
        // The user's own event, not an invite: an invite's title is someone else's words.
        fromMe: !ev.invited,
        minutes: ev.allDay ? null : (new Date(ev.end).getTime() - start) / 60_000
      }
    };
  },
  focus: focusMoment,
  window: () => null
};

const isDayKind = (kind: string): kind is DayKind =>
  (DAY_KINDS as readonly string[]).includes(kind);

/** Window titles by their stretch's focus event: `apps.front:<ms>:<n>` joins `apps.front:<ms>`. */
function windowsByFocus(events: LoggedEvent[]): Batch['windows'] {
  const out: Batch['windows'] = new Map();
  for (const e of events) {
    if (e.kind !== 'window') continue;
    const title = str(e.body.title);
    const minutes = e.body.minutes;
    if (!title || typeof minutes !== 'number') continue;
    const focus = e.id.slice(0, e.id.lastIndexOf(':'));
    out.set(focus, [...(out.get(focus) ?? []), { title, minutes }]);
  }
  return out;
}

async function run(events: LoggedEvent[], now: Date): Promise<void> {
  const db = (await memory()).db;
  const batch: Batch = { now, windows: windowsByFocus(events) };
  // A message the old watcher had read, or passed in a breather, before the update is no moment.
  const readBefore = await readBeforeUpdate('watch');
  for (const e of events) {
    if (!isDayKind(e.kind) || readBefore(e)) continue;
    const p = PROJECT[e.kind](e, batch);
    if (!p) continue;
    const r = p.row;
    await db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me, minutes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (id) do ${
         p.fresh
           ? // A new title clears the meaning vector made from the old one, so it is made again.
             `update set at = excluded.at, title = excluded.title, minutes = excluded.minutes,
               from_me = excluded.from_me,
               embedding = case when moments.title = excluded.title then moments.embedding end`
           : 'nothing'
       }`,
      [
        r.id,
        r.at,
        r.source,
        r.app,
        r.kind,
        r.title,
        r.detail,
        r.who,
        r.conversation,
        r.fromMe,
        r.minutes
      ]
    );
  }
}

/** The day's moments. Listed before the commitments processor, whose `keep` reads them. */
export const moments: CoreProcessor = {
  id: 'uuli.moments',
  listens: [...DAY_KINDS],
  active: async (now) => (await collectingState(now)) !== null,
  run
};
