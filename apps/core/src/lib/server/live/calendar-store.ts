// Where a calendar change is written: the same store the calendar is read from. In Uuli.app on a
// Mac, macOS's own calendar access (EventKit) through the bundled helper `uuli-calendar`, never by
// opening or scripting Calendar. In a scan copy (`UULI_SCAN_HOME`), the invented person's own
// Calendar database in their home, so an eval tests the same path and never touches this Mac's
// calendar. Anywhere else (development, a scratch copy, a test with no stand-in) nothing is
// written, and the answer says why.
// docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
import { floatingDay, startOfDay } from '@uuli/contract';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APPLE_EPOCH_OFFSET, CALENDAR_DB } from '@uuli/funnel';
import { isSandboxed } from '@uuli/platform';
import { isScratchCopy } from '../homes.ts';

/** One occurrence as the store holds it: what Undo puts back. */
export interface EventImage {
  /** The store's own id: Calendar's row in a home's database, EventKit's item id on a Mac. */
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  notes?: string;
  /** One occurrence of a repeating event: a change touches this one only. */
  repeats: boolean;
  /** Someone else organised it: never Uuli's to change. */
  invited: boolean;
  /** The calendar it is in may be changed (not subscribed, not shared read-only). */
  writable: boolean;
}

/** An occurrence named for a change: the store's id when known, else its title and start. */
export interface EventRef {
  id?: string;
  title: string;
  start: string;
  calendar?: string | null;
}

/** A new event. `start` and `end` are instants; an all-day event's are its local midnights. */
export interface NewEvent {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar?: string | null;
  notes?: string | null;
}

/** One calendar a new event may go on, as the store names it. */
export interface CalendarInfo {
  title: string;
  /** Where a new event goes when no calendar is named. */
  default: boolean;
  /** The user may add to it (not subscribed, not shared with them read-only). */
  writable: boolean;
}

/** What a change may set on one occurrence. */
export interface EventPatch {
  start?: string;
  end?: string;
  title?: string;
}

/** Why a store did not change anything. Each has Uuli's words in `WHY`. */
export type StoreWhy =
  | 'needs-app'
  | 'copy'
  | 'not-here'
  | 'not-asked'
  | 'write-only'
  | 'denied'
  | 'restricted'
  | 'not-found'
  | 'read-only'
  | 'invited'
  | 'no-calendar'
  | 'failed';

export type Answer<T> = ({ ok: true } & T) | { ok: false; why: StoreWhy; detail?: string };

/** The access macOS gives Uuli to the calendar, or `none` where no store can be written. */
export type CalendarAccess = 'full' | 'write-only' | 'not-asked' | 'denied' | 'restricted' | 'none';

export interface CalendarStore {
  /** `mac`: EventKit in Uuli.app. `home`: a home's own Calendar database (a scan copy, a test). */
  kind: 'mac' | 'home';
  /** Set on a store that can never take a change here, with the reason. */
  never?: StoreWhy;
  access(): Promise<CalendarAccess>;
  /** macOS's prompt for access, once, on the user's click or their first ask. */
  ask(): Promise<CalendarAccess>;
  /** The calendars a new event may go on. Never asks macOS: without access, says why. */
  calendars(): Promise<Answer<{ calendars: CalendarInfo[] }>>;
  find(ref: EventRef): Promise<Answer<{ event: EventImage }>>;
  add(e: NewEvent): Promise<Answer<{ event: EventImage }>>;
  change(
    ref: EventRef,
    patch: EventPatch
  ): Promise<Answer<{ before: EventImage; event: EventImage }>>;
  remove(ref: EventRef): Promise<Answer<{ before: EventImage }>>;
}

/** Uuli's words for each reason, for the AI and for the user's screen. */
export const WHY: Record<StoreWhy, string> = {
  'needs-app':
    'Changing the calendar needs the Uuli app. This copy runs in development, where Uuli reads the calendar but never changes it.',
  copy: "This is a test copy of Uuli, so it never changes this Mac's calendar.",
  'not-here': 'Uuli can change the calendar only on a Mac.',
  'not-asked':
    'macOS has not let Uuli into the calendar yet. In Settings, under Your AI, press "Let Uuli into Calendar", then ask again.',
  'write-only':
    'macOS lets Uuli only add events. To move, rename or remove one, give Uuli full access: System Settings, Privacy & Security, Calendars.',
  denied:
    'macOS keeps Uuli out of the calendar. To let it in: System Settings, Privacy & Security, Calendars, then turn on Uuli.',
  restricted: 'This Mac does not allow apps to change the calendar.',
  'not-found': 'That event is not on the calendar any more, so nothing changed.',
  'read-only':
    'That calendar cannot be changed: it is subscribed or shared with the user read-only.',
  invited:
    'Someone else organised that event, so Uuli never changes it. Uuli can draft a reply to them instead.',
  'no-calendar': 'There is no calendar the user can change to put it in.',
  failed: 'The calendar did not take the change.'
};

// ---------------------------------------------------------------------------------------------
// A home's own Calendar database: the store a scan copy reads, written the way Calendar keeps it.

const toApple = (iso: string) => Math.round(Date.parse(iso) / 1000 - APPLE_EPOCH_OFFSET);
const fromApple = (s: number) => new Date((s + APPLE_EPOCH_OFFSET) * 1000).toISOString();
/** An all-day event is stored floating: its day's UTC midnight, whatever the zone. */
const floating = (iso: string) => {
  const d = new Date(iso);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 1000 - APPLE_EPOCH_OFFSET;
};
/** A floating all-day time back as the local midnight of its day. */
const fromFloating = (s: number) =>
  startOfDay(floatingDay(new Date((s + APPLE_EPOCH_OFFSET) * 1000))).toISOString();

type Row = Record<string, number | string | null | bigint>;

/** A home's Calendar database as a store. Each call opens it, changes it in one step, closes it. */
export function homeStore(home: string): CalendarStore {
  const path = join(home, CALENDAR_DB);
  const open = <T>(work: (db: DatabaseSync, cols: (t: string) => Set<string>) => T): T => {
    const db = new DatabaseSync(path);
    try {
      const cols = (t: string) =>
        new Set(
          (
            db.prepare(`select name from pragma_table_info('${t}')`).all() as { name: string }[]
          ).map((c) => c.name)
        );
      return work(db, cols);
    } finally {
      db.close();
    }
  };
  const start = (o: Row) => Number(o.occurrence_start_date ?? o.occurrence_date);
  const image = (db: DatabaseSync, item: Row, at: number): EventImage => {
    const len = Number(item.end_date) - Number(item.start_date);
    const allDay = Number(item.all_day) === 1;
    const cal = db.prepare('select title from Calendar where ROWID = ?').get(item.calendar_id) as
      { title: string } | undefined;
    const organiser =
      item.organizer_id == null
        ? null
        : (db.prepare('select is_self from Participant where ROWID = ?').get(item.organizer_id) as
            { is_self: number | null } | undefined);
    return {
      id: String(item.ROWID),
      title: String(item.summary ?? ''),
      start: allDay ? fromFloating(at) : fromApple(at),
      end: allDay ? fromFloating(at + len) : fromApple(at + len),
      allDay,
      calendar: cal?.title ?? '',
      ...(item.description ? { notes: String(item.description) } : {}),
      repeats: Number(item.has_recurrences) === 1,
      invited: !!organiser && Number(organiser.is_self ?? 1) === 0,
      writable: true
    };
  };
  /** The occurrence a ref names: its item row and its start in Calendar's seconds. */
  const locate = (db: DatabaseSync, ref: EventRef): { item: Row; at: number } | null => {
    const near = [toApple(ref.start), floating(ref.start)];
    const occ = db
      .prepare(
        `select event_id, occurrence_date, occurrence_start_date from OccurrenceCache
         where abs(coalesce(occurrence_start_date, occurrence_date) - ?) < 60
            or abs(coalesce(occurrence_start_date, occurrence_date) - ?) < 60`
      )
      .all(near[0], near[1]) as Row[];
    const items = occ.flatMap((o) => {
      const item = db.prepare('select * from CalendarItem where ROWID = ?').get(o.event_id) as
        Row | undefined;
      return item ? [{ item, at: start(o) }] : [];
    });
    const byId = ref.id ? items.find((i) => String(i.item.ROWID) === ref.id) : undefined;
    if (byId) return byId;
    const want = ref.title.trim().toLowerCase();
    const named = items.filter(
      (i) =>
        String(i.item.summary ?? '')
          .trim()
          .toLowerCase() === want
    );
    return named.length === 1 ? named[0] : null;
  };
  const occurrence = (db: DatabaseSync, cols: Set<string>, id: number, at: number) => {
    const names = [
      'event_id',
      'occurrence_date',
      ...(cols.has('occurrence_start_date') ? ['occurrence_start_date'] : [])
    ];
    db.prepare(
      `insert into OccurrenceCache (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`
    ).run(id, at, ...(names.length === 3 ? [at] : []));
  };
  const dropOccurrence = (db: DatabaseSync, id: number | bigint | string | null, at: number) =>
    db
      .prepare(
        `delete from OccurrenceCache where event_id = ?
           and coalesce(occurrence_start_date, occurrence_date) = ?`
      )
      .run(id, at);
  const now = () => Math.round(Date.now() / 1000 - APPLE_EPOCH_OFFSET);
  const allCalendars = (db: DatabaseSync) =>
    db.prepare('select ROWID as id, title from Calendar order by ROWID').all() as {
      id: number;
      title: string;
    }[];
  /** Where a new event goes with no calendar named: Home, else the first. */
  const defaultOf = (all: { id: number; title: string }[]) =>
    all.find((c) => c.title === 'Home') ?? all[0];
  /** The calendar named, by its whole title in any case, else the default; null when named and not there. */
  const calendarId = (db: DatabaseSync, name?: string | null): number | null => {
    const all = allCalendars(db);
    const want = (name ?? '').trim().toLowerCase();
    if (!want) return defaultOf(all)?.id ?? null;
    return all.find((c) => c.title.toLowerCase() === want)?.id ?? null;
  };
  /** Adds an item and its one occurrence; gives its row. */
  const insert = (
    db: DatabaseSync,
    cols: (t: string) => Set<string>,
    e: NewEvent,
    calendar: number
  ): number => {
    const s = e.allDay ? floating(e.start) : toApple(e.start);
    const end = e.allDay ? floating(e.end) : toApple(e.end);
    const item = cols('CalendarItem');
    if (e.notes && !item.has('description'))
      db.exec('alter table CalendarItem add column description text');
    const r = db
      .prepare(
        `insert into CalendarItem (summary, start_date, end_date, all_day, calendar_id,
           has_recurrences, status, last_modified${e.notes ? ', description' : ''})
         values (?, ?, ?, ?, ?, 0, 1, ?${e.notes ? ', ?' : ''})`
      )
      .run(e.title, s, end, e.allDay ? 1 : 0, calendar, now(), ...(e.notes ? [e.notes] : []));
    const id = Number(r.lastInsertRowid);
    occurrence(db, cols('OccurrenceCache'), id, s);
    return id;
  };
  const guard = (ev: EventImage): Answer<object> | null =>
    ev.invited
      ? { ok: false, why: 'invited' }
      : !ev.writable
        ? { ok: false, why: 'read-only' }
        : null;

  const store: CalendarStore = {
    kind: 'home',
    access: async () => (existsSync(path) ? 'full' : 'none'),
    ask: async () => (existsSync(path) ? 'full' : 'none'),
    async calendars() {
      if (!existsSync(path)) return { ok: false, why: 'no-calendar' };
      return open((db) => {
        const all = allCalendars(db);
        const first = defaultOf(all);
        return {
          ok: true,
          calendars: all.map((c) => ({ title: c.title, default: c === first, writable: true }))
        };
      });
    },
    async find(ref) {
      if (!existsSync(path)) return { ok: false, why: 'not-found' };
      return open((db) => {
        const at = locate(db, ref);
        return at
          ? { ok: true, event: image(db, at.item, at.at) }
          : { ok: false, why: 'not-found' };
      });
    },
    async add(e) {
      if (!existsSync(path)) return { ok: false, why: 'no-calendar' };
      return open((db, cols) => {
        const cal = calendarId(db, e.calendar);
        if (cal === null) return { ok: false, why: 'no-calendar' };
        const id = insert(db, cols, e, cal);
        const item = db.prepare('select * from CalendarItem where ROWID = ?').get(id) as Row;
        return { ok: true, event: image(db, item, Number(item.start_date)) };
      });
    },
    async change(ref, patch) {
      if (!existsSync(path)) return { ok: false, why: 'not-found' };
      return open((db, cols) => {
        const at = locate(db, ref);
        if (!at) return { ok: false, why: 'not-found' };
        const before = image(db, at.item, at.at);
        const no = guard(before);
        if (no) return no as Answer<never>;
        const length = Date.parse(before.end) - Date.parse(before.start);
        const startIso = patch.start ?? before.start;
        const endIso =
          patch.end ??
          (patch.start ? new Date(Date.parse(startIso) + length).toISOString() : before.end);
        const next: NewEvent = {
          title: patch.title ?? before.title,
          start: startIso,
          end: endIso,
          allDay: before.allDay,
          calendar: before.calendar,
          ...(before.notes ? { notes: before.notes } : {})
        };
        db.exec('begin');
        try {
          let id: number;
          if (before.repeats) {
            // One occurrence of a repeat: it leaves the series as an event of its own, as Calendar
            // keeps a changed occurrence, and the rest of the series stays as it was.
            dropOccurrence(db, at.item.ROWID, at.at);
            id = insert(db, cols, next, Number(at.item.calendar_id));
          } else {
            id = Number(at.item.ROWID);
            const s = before.allDay ? floating(next.start) : toApple(next.start);
            const end = before.allDay ? floating(next.end) : toApple(next.end);
            db.prepare(
              `update CalendarItem set summary = ?, start_date = ?, end_date = ?, last_modified = ?
               where ROWID = ?`
            ).run(next.title, s, end, now(), id);
            dropOccurrence(db, id, at.at);
            occurrence(db, cols('OccurrenceCache'), id, s);
          }
          db.exec('commit');
          const item = db.prepare('select * from CalendarItem where ROWID = ?').get(id) as Row;
          return { ok: true, before, event: image(db, item, Number(item.start_date)) };
        } catch (e) {
          db.exec('rollback');
          return { ok: false, why: 'failed', detail: String(e) };
        }
      });
    },
    async remove(ref) {
      if (!existsSync(path)) return { ok: false, why: 'not-found' };
      return open((db) => {
        const at = locate(db, ref);
        if (!at) return { ok: false, why: 'not-found' };
        const before = image(db, at.item, at.at);
        const no = guard(before);
        if (no) return no as Answer<never>;
        db.exec('begin');
        try {
          dropOccurrence(db, at.item.ROWID, at.at);
          if (!before.repeats)
            db.prepare('delete from CalendarItem where ROWID = ?').run(at.item.ROWID);
          db.exec('commit');
        } catch (e) {
          db.exec('rollback');
          return { ok: false, why: 'failed', detail: String(e) };
        }
        return { ok: true, before };
      });
    }
  };
  return store;
}

// ---------------------------------------------------------------------------------------------
// EventKit in Uuli.app, through the bundled helper.

/** Where the app keeps the helper: <resources>/server/bin/uuli-calendar. */
export const helperPath = (env: NodeJS.ProcessEnv = process.env): string | null =>
  env.UULI_RESOURCES ? join(env.UULI_RESOURCES, 'server', 'bin', 'uuli-calendar') : null;

/** How long one change may take; macOS's prompt waits for the user, up to two minutes. */
const CHANGE_MS = 20_000;
const ASK_MS = 125_000;

function runHelper(bin: string, req: object, ms: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const child = execFile(bin, [], { timeout: ms, maxBuffer: 1 << 20 }, (err, stdout) => {
      try {
        resolve(JSON.parse(String(stdout).trim()) as Record<string, unknown>);
      } catch {
        resolve({ ok: false, why: 'failed', detail: err ? String(err.message) : 'no answer' });
      }
    });
    child.stdin?.end(JSON.stringify(req));
  });
}

const ACCESS: readonly CalendarAccess[] = [
  'full',
  'write-only',
  'not-asked',
  'denied',
  'restricted'
];

/** EventKit through the helper at `bin`. */
export function macStore(bin: string): CalendarStore {
  const access = async (op: 'status' | 'ask'): Promise<CalendarAccess> => {
    const r = await runHelper(bin, { op }, op === 'ask' ? ASK_MS : CHANGE_MS);
    const a = r.access as CalendarAccess;
    return r.ok && ACCESS.includes(a) ? a : 'none';
  };
  const answer = <T>(
    r: Record<string, unknown>,
    pick: (r: Record<string, unknown>) => T
  ): Answer<T> =>
    r.ok
      ? { ok: true, ...pick(r) }
      : {
          ok: false,
          why: (typeof r.why === 'string' && r.why in WHY ? r.why : 'failed') as StoreWhy,
          ...(typeof r.detail === 'string' ? { detail: r.detail } : {})
        };
  /** The first change asks macOS once: the user just asked for it, so the prompt is expected. */
  const ready = async (): Promise<StoreWhy | null> => {
    let a = await access('status');
    if (a === 'not-asked') a = await access('ask');
    if (a === 'full' || a === 'write-only') return null;
    return a === 'none' ? 'failed' : a;
  };
  return {
    kind: 'mac',
    access: () => access('status'),
    ask: () => access('ask'),
    async calendars() {
      const a = await access('status');
      if (a !== 'full' && a !== 'write-only')
        return { ok: false, why: a === 'none' ? 'failed' : a };
      return answer(await runHelper(bin, { op: 'calendars' }, CHANGE_MS), (r) => ({
        calendars: (Array.isArray(r.calendars) ? r.calendars : []) as CalendarInfo[]
      }));
    },
    async find(ref) {
      return answer(await runHelper(bin, { op: 'find', ref }, CHANGE_MS), (r) => ({
        event: r.event as EventImage
      }));
    },
    async add(event) {
      const no = await ready();
      if (no) return { ok: false, why: no };
      return answer(await runHelper(bin, { op: 'add', event }, CHANGE_MS), (r) => ({
        event: r.event as EventImage
      }));
    },
    async change(ref, patch) {
      const no = await ready();
      if (no) return { ok: false, why: no };
      return answer(await runHelper(bin, { op: 'change', ref, ...patch }, CHANGE_MS), (r) => ({
        before: r.before as EventImage,
        event: r.event as EventImage
      }));
    },
    async remove(ref) {
      const no = await ready();
      if (no) return { ok: false, why: no };
      return answer(await runHelper(bin, { op: 'remove', ref }, CHANGE_MS), (r) => ({
        before: r.before as EventImage
      }));
    }
  };
}

// ---------------------------------------------------------------------------------------------

/** No store here: every change answers `why`. */
export function noStore(why: StoreWhy): CalendarStore {
  const no = async () => ({ ok: false as const, why });
  return {
    kind: 'mac',
    never: why,
    access: async () => 'none',
    ask: async () => 'none',
    calendars: no,
    find: no,
    add: no,
    change: no,
    remove: no
  };
}

let standIn: CalendarStore | null = null;

/** For tests: a stand-in store, or null to pick as the app does. */
export function useCalendarStore(store: CalendarStore | null): void {
  standIn = store;
}

/** The store a change goes to here, or one that says why there is none. */
export function calendarStore(env: NodeJS.ProcessEnv = process.env): CalendarStore {
  if (standIn) return standIn;
  // A scan copy: the invented person's own calendar, never this Mac's.
  if (env.UULI_SCAN_HOME) return homeStore(env.UULI_SCAN_HOME);
  if (isSandboxed(env) || isScratchCopy(env)) return noStore('copy');
  if (process.platform !== 'darwin') return noStore('not-here');
  if (env.UULI_APP !== '1') return noStore('needs-app');
  const bin = helperPath(env);
  return bin && existsSync(bin) ? macStore(bin) : noStore('needs-app');
}
