// The messages source: the one place the core reads Messages, WhatsApp and chat alerts, only with
// "Messages and chats" on. Imports neither `read.ts` nor the processor list: writing's corpus
// imports this file, and the list imports writing's processor.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  DAY_MS,
  type JsonValue,
  type MissedWhy,
  type ReadContext,
  type UuliEvent
} from '@uuli/contract';
import {
  IMESSAGE_DB,
  identityKey,
  NOTIFICATIONS_DB,
  readAlerts,
  readContacts,
  readDown,
  readIMessage,
  readWhatsApp,
  runFile,
  YEAR_AGO,
  type Contact,
  type HeldRow,
  type Msg,
  type ReadDown,
  type ReadOptions,
  type ReadResult,
  WHATSAPP_DB,
  windowsAlertCursor
} from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { available, os, type FeatureId } from '@uuli/platform';
import type { DayKind } from '../processors/moments.ts';
import { CARD, chatKey, people } from '../processors/people.ts';
import { processorCursor, resetProcessor, type CoreProcessor } from '../processors/run.ts';
import { noteChatReads, type AppRead, type ChatApp } from './chat-reads.ts';

const ID = 'messages';

/** The three databases, named as each `Msg.id` starts: `imessage:42`, `whatsapp:7`, `alert:3`. */
type Db = 'imessage' | 'whatsapp' | 'alert';

/** The last row read in each database. A database with no row yet has not been read. */
type Rows = Partial<Record<Db, number>>;

/**
 * Rows still to read below the cursor: those under `row` dated from the store's `start` up to
 * `before`. A first read takes the recent days whole and leaves the rest of the year to this.
 */
interface Back {
  row: number;
  before: string;
}

/**
 * Where each database was read to: its last row, plus rows at or below it dated after the read,
 * held until due, and what a first read left to read further back. Apps number rows by thread,
 * not date, so the cursor can pass a future row.
 */
interface Cursor {
  last: Rows;
  held: Partial<Record<Db, HeldRow[]>>;
  back: Partial<Record<Db, Back>>;
}

/** How many days a first read takes whole, newest first: the scan's own window. */
export const RECENT_DAYS = 90;

/** At most this many held rows per database, or the cursor would grow without bound. */
const MAX_HELD = 50;

interface Store {
  read(home: string, opts: ReadOptions, contacts: Map<string, Contact>): Promise<ReadResult>;
  /** How far back reads reach: a year for the chat apps, two days for alerts. */
  start(now: Date): Date;
  /**
   * The chat apps' own app name and the recent days a first read takes whole, newest first in
   * batches (`readDown`), before later reads reach back to `start`. Alerts have none: they read
   * oldest first from `start`.
   */
  chat?: { app: ChatApp; recent(now: Date): Date };
  /**
   * At most this many rows after the cursor in one read, and in one read further back (a look-back
   * past the recent days, or the rest of a first read, or the alerts' first read).
   */
  limits: { after: number; back: number };
  /** The database, under the home folder, and the query for its newest row. */
  path: string;
  newest: string;
}

const STORES: Record<Db, Store> = {
  imessage: {
    read: readIMessage,
    start: YEAR_AGO,
    chat: { app: 'Messages', recent: (now) => recentFrom(now) },
    limits: { after: 2000, back: 100_000 },
    path: IMESSAGE_DB,
    newest: 'select max(ROWID) from message'
  },
  whatsapp: {
    read: (home, opts, contacts) => readWhatsApp(home, opts, contacts),
    start: YEAR_AGO,
    chat: { app: 'WhatsApp', recent: (now) => recentFrom(now) },
    limits: { after: 2000, back: 40_000 },
    path: WHATSAPP_DB,
    newest: 'select max(Z_PK) from ZWAMESSAGE'
  },
  // macOS keeps only recent alerts, so a first read looks two days back.
  alert: {
    read: (home, opts) => readAlerts(home, opts),
    start: (now) => new Date(now.getTime() - 2 * DAY_MS),
    limits: { after: 500, back: 1000 },
    path: NOTIFICATIONS_DB,
    newest: 'select max(rec_id) from record'
  }
};

function recentFrom(now: Date): Date {
  return new Date(now.getTime() - RECENT_DAYS * DAY_MS);
}

const DBS = Object.keys(STORES) as Db[];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';

/** A held row from a saved cursor, checked, or null. */
function heldRow(v: unknown): HeldRow | null {
  if (!isRecord(v) || typeof v.row !== 'number' || !Number.isInteger(v.row)) return null;
  if (typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) return null;
  return { row: v.row, at: v.at };
}

/** A back part from a saved cursor, checked, or null. */
function backOf(v: unknown): Back | null {
  if (!isRecord(v) || typeof v.row !== 'number' || !Number.isInteger(v.row)) return null;
  if (typeof v.before !== 'string' || Number.isNaN(Date.parse(v.before))) return null;
  return { row: v.row, before: v.before };
}

/**
 * A saved cursor from a setting, checked. Saved as `{"imessage": 42, ..., "held": {...}, "back":
 * {...}}`, the held and back parts only when a row is held or still to read.
 */
function parseCursor(saved: string | undefined): Cursor {
  const cursor: Cursor = { last: {}, held: {}, back: {} };
  if (saved === undefined) return cursor;
  let value: unknown;
  try {
    value = JSON.parse(saved);
  } catch {
    return cursor;
  }
  if (!isRecord(value)) return cursor;
  for (const db of DBS) {
    const row = value[db];
    if (typeof row === 'number' && Number.isInteger(row)) cursor.last[db] = row;
    const held = isRecord(value.held) ? value.held[db] : undefined;
    const rows = Array.isArray(held) ? held.map(heldRow).filter((h) => h !== null) : [];
    if (rows.length) cursor.held[db] = rows;
    const back = backOf(isRecord(value.back) ? value.back[db] : undefined);
    if (back) cursor.back[db] = back;
  }
  return cursor;
}

function saveCursor(cursor: Cursor): string {
  const held = Object.fromEntries(
    Object.entries(cursor.held).filter(([, rows]) => rows && rows.length > 0)
  );
  const back = Object.fromEntries(Object.entries(cursor.back).filter(([, b]) => !!b));
  return JSON.stringify({
    ...cursor.last,
    ...(Object.keys(held).length ? { held } : {}),
    ...(Object.keys(back).length ? { back } : {})
  });
}

/** Whether a row is one a first read left to read further back, not one the cursor passed. */
function stillBack(cursor: Cursor, db: Db, row: number, at: string): boolean {
  const back = cursor.back[db];
  return !!back && row < back.row && at < back.before;
}

/** Held rows once each by row, soonest due first. */
function heldOnce(rows: HeldRow[]): HeldRow[] {
  const byRow = new Map(rows.map((h) => [h.row, h]));
  return [...byRow.values()].sort((a, b) => a.at.localeCompare(b.at) || a.row - b.row);
}

/** Which database and row an event came from, from its id: `messages:imessage:42`. */
function rowOf(event: UuliEvent): { db: Db; row: number } | null {
  const [source, db, row] = event.id.split(':');
  if (source !== ID || !DBS.includes(db as Db)) return null;
  return { db: db as Db, row: Number(row) };
}

/**
 * A message's event id: `messages:<id>`. A mail (`mail:<row>`, the mail source's) is its own id,
 * since its source is named in it already.
 */
const eventIdOf = (m: Msg): UuliEvent['id'] =>
  m.id.startsWith('mail:') ? (m.id as UuliEvent['id']) : `${ID}:${m.id}`;

/** One message as a log event: the one shape a message takes in the log. */
export function messageEvent(m: Msg, seen: string): UuliEvent {
  const body: { [key: string]: JsonValue } = {
    text: m.text,
    conversation: m.conversation,
    fromMe: m.fromMe,
    app: m.app,
    group: m.group
  };
  if (m.sender !== undefined) body.sender = m.sender;
  if (m.conversationName !== undefined) body.conversationName = m.conversationName;
  if (m.subject !== undefined) body.subject = m.subject;
  if (m.bulk) body.bulk = true;
  if (m.addressed) body.addressed = m.addressed;
  if (m.contact) body.contact = true;
  if (m.attachments?.length) body.attachments = m.attachments;
  if (m.replyTo !== undefined) body.replyTo = m.replyTo;
  return {
    id: eventIdOf(m),
    at: m.at,
    seen,
    source: m.id.startsWith('mail:') ? 'mail' : ID,
    kind: m.id.startsWith('alert:') ? ('alert' satisfies DayKind) : ('message' satisfies DayKind),
    // The people processor takes the first handle as the sender's; in a one-to-one chat that is
    // the conversation's handle.
    handles: m.group && m.senderHandle ? [m.senderHandle, m.conversation] : [m.conversation],
    body
  };
}

/** Where a card event's id starts: then the card, then a hash of its keys. */
const CARD_ID = `${ID}:card:`;

/**
 * One event per Contacts card with two or more keys that names a one-to-one chat in `events` or is
 * in `linked`: how the people processor learns a phone and an address are one person. Handles are
 * the sorted keys; the body is empty (the name stays in Contacts). The id hashes the keys, so a
 * card whose keys changed logs a new event (`dropOutdatedCards` removes the old).
 */
export function cardEvents(
  contacts: Map<string, Contact>,
  events: UuliEvent[],
  seen: string,
  linked: Set<string>
): UuliEvent[] {
  const keys = new Map<string, string[]>();
  for (const [handle, { card }] of contacts) {
    const key = identityKey(handle);
    if (key) keys.set(card, [...(keys.get(card) ?? []), key]);
  }
  const chats = new Set(events.filter((e) => e.kind === 'message').map(chatKey));
  return [...keys]
    .filter(
      ([card, held]) => held.length >= 2 && (linked.has(card) || held.some((k) => chats.has(k)))
    )
    .map(([card, held]) => {
      const handles = held.sort();
      const hash = createHash('sha1').update(handles.join('\n')).digest('hex').slice(0, 12);
      return {
        id: `${CARD_ID}${card}:${hash}`,
        at: seen,
        seen,
        source: ID,
        kind: CARD,
        handles,
        body: {}
      };
    });
}

/** The card a card event's id names. */
const cardOf = (id: string): string => id.slice(CARD_ID.length).split(':')[0];

/**
 * Removes each of `logged` whose card is logged again with other keys, so a removed key stops
 * linking. A merge cannot be split in place, so the people processor replays the log, as Forget.
 */
async function dropOutdatedCards(logged: UuliEvent[], cards: UuliEvent[]): Promise<void> {
  const ids = new Set(cards.map((e) => e.id));
  const read = new Set(cards.map((e) => cardOf(e.id)));
  const outdated = logged.filter((e) => read.has(cardOf(e.id)) && !ids.has(e.id));
  if (outdated.length === 0) return;
  await (await memory()).deleteEvents(outdated.map((e) => e.id));
  await resetProcessor(people.id);
}

/**
 * The message a logged event carries: the inverse of `messageEvent`, each field checked. Null when
 * its text was taken out and not read again, or it is not a message.
 */
export function messageOf(e: UuliEvent): Msg | null {
  const b = e.body;
  const mail = e.id.startsWith('mail:');
  const prefix = mail ? '' : `${ID}:`;
  if (
    (!mail && !e.id.startsWith(prefix)) ||
    typeof b.text !== 'string' ||
    typeof b.conversation !== 'string' ||
    typeof b.app !== 'string' ||
    typeof b.fromMe !== 'boolean' ||
    typeof b.group !== 'boolean'
  )
    return null;
  const optional = (v: JsonValue | undefined) => (typeof v === 'string' ? v : undefined);
  return {
    id: e.id.slice(prefix.length),
    at: e.at,
    app: b.app,
    fromMe: b.fromMe,
    conversation: b.conversation,
    conversationName: optional(b.conversationName),
    group: b.group,
    sender: optional(b.sender),
    ...(b.group && e.handles[0] !== b.conversation ? { senderHandle: e.handles[0] } : {}),
    text: b.text,
    replyTo: optional(b.replyTo),
    // Contacts knows the sender, by their address or number (any app that says so).
    ...(b.contact === true ? { contact: true } : {}),
    ...(mail ? mailExtras(b) : {})
  };
}

/**
 * A mail's subject, bulk mark, how it reached the user, whether Contacts knows its sender and its
 * attachment names, from its event body.
 */
function mailExtras(
  b: UuliEvent['body']
): Pick<Msg, 'subject' | 'bulk' | 'attachments' | 'addressed' | 'contact'> {
  const names = Array.isArray(b.attachments)
    ? b.attachments.filter((a): a is string => typeof a === 'string')
    : [];
  return {
    ...(typeof b.subject === 'string' ? { subject: b.subject } : {}),
    ...(b.bulk === true ? { bulk: true } : {}),
    ...(b.addressed === 'to' || b.addressed === 'cc' || b.addressed === 'none'
      ? { addressed: b.addressed }
      : {}),
    ...(b.contact === true ? { contact: true } : {}),
    ...(names.length ? { attachments: names } : {})
  };
}

/** What one database's reads reached, for the re-read's `covered` check. */
interface Reach {
  /** The highest row the whole read saw. */
  top: number;
  /** Rows up to `top` dated from here on were all read. */
  from: string;
}

/**
 * The rows after the cursor in each database and its held rows now due; with `from`, also rows
 * dated `from` on. Rows dated after `ctx.now` are held, not logged. The cursor never moves back.
 * Messages and WhatsApp read their recent days whole, newest first in batches: a first read takes
 * the last `RECENT_DAYS` and leaves the rest of the year to later reads (`Back`), which go on
 * newest first below where it began, so no row between is skipped. An unreadable database or
 * held-row overflow is named as missed; a held row is not. How each chat app and Contacts went is
 * noted for the screens (`chat-reads.ts`).
 */
async function* readMessages(
  ctx: ReadContext,
  since: string | undefined,
  from: Date | undefined,
  covered?: (covers: (event: UuliEvent) => boolean) => void
): AsyncIterable<UuliEvent> {
  if (ctx.switches.messages !== true) return;
  const cursor = parseCursor(since);
  const next: Cursor = { last: { ...cursor.last }, held: {}, back: { ...cursor.back } };
  const now = ctx.now.toISOString();
  const { contacts, state: contactsRead } = await readContacts(ctx.home);
  const found = new Map<string, Msg>();
  const reached: Partial<Record<Db, Reach>> = {};
  const apps: Partial<Record<ChatApp, { state: AppRead; newest?: string }>> = {};
  await Promise.all(
    DBS.map(async (db) => {
      const store = STORES[db];
      const read = (o: ReadOptions) => store.read(ctx.home, o, contacts);
      const held = cursor.held[db] ?? [];
      const due = held.filter((h) => h.at <= now);
      const stillHeld = held.filter((h) => h.at > now);
      // Each reason once.
      const failed = new Set<MissedWhy>();
      let newest: string | undefined;
      const take = (r: { messages: Msg[]; held: HeldRow[] }) => {
        for (const m of r.messages) {
          found.set(m.id, m);
          if (!newest || m.at > newest) newest = m.at;
        }
        stillHeld.push(...r.held);
      };
      // No database: the app is not on this Mac, so nothing is left unread.
      const fail = (reason: Extract<ReadResult, { ok: false }>['reason']) => {
        if (reason !== 'missing') failed.add(reason === 'denied' ? 'denied' : 'unreadable');
      };
      let missing = false;
      const failRead = (reason: Extract<ReadResult, { ok: false }>['reason']) => {
        if (reason === 'missing') missing = true;
        fail(reason);
      };

      if (store.chat) await readChat(db, store, store.chat, read, take, failRead);
      else await readAlertsStore(db, store, read, take, failRead);

      if (due.length) {
        const r = await read({ rows: due.map((h) => h.row), until: ctx.now });
        // A due row whose read failed waits for the next one, as the cursor does. Held rows are
        // at or below the cursor already, so reading them moves nothing.
        if (r.ok) take(r);
        else {
          stillHeld.push(...due);
          fail(r.reason);
        }
      }
      for (const why of failed) ctx.missed(db, why);
      const kept = heldOnce(stillHeld);
      if (kept.length > MAX_HELD) ctx.missed(db, 'cap');
      if (kept.length) next.held[db] = kept.slice(0, MAX_HELD);
      if (store.chat)
        apps[store.chat.app] =
          missing && !failed.size
            ? { state: 'missing' }
            : {
                state: failed.has('denied') ? 'denied' : failed.size ? 'unreadable' : 'read',
                ...(newest ? { newest } : {})
              };
    })
  );

  /** A chat app: rows after the cursor, its recent days whole, then further back. */
  async function readChat(
    db: Db,
    store: Store,
    chat: NonNullable<Store['chat']>,
    read: (o: ReadOptions) => Promise<ReadResult>,
    take: (r: { messages: Msg[]; held: HeldRow[] }) => void,
    fail: (reason: Extract<ReadResult, { ok: false }>['reason']) => void
  ): Promise<void> {
    const after = cursor.last[db];
    const first = after === undefined;
    const recent = chat.recent(ctx.now);
    const start = store.start(ctx.now);
    if (!first) {
      const r = await read({ after, limit: store.limits.after, until: ctx.now });
      if (!r.ok) fail(r.reason);
      else {
        take(r);
        next.last[db] = Math.max(next.last[db] ?? 0, r.last);
      }
    }
    // The recent days whole: on a first read, or when a reader asks for them. Rows above the
    // cursor are read whatever their date, so moving the cursor to the top skips none.
    const recentFrom = first ? recent : from ? later(from, recent) : null;
    let whole: ReadDown | null = null;
    if (recentFrom) {
      // Taken before the read: rows above it came after and are the next read's.
      const top = first ? await newestRow(ctx.home, db) : null;
      const r = await readDown(read, {
        since: recentFrom,
        until: ctx.now,
        ...(first ? {} : { orAfter: after })
      });
      take(r);
      if (r.failed) fail(r.failed);
      else {
        whole = r;
        reached[db] = { top: r.top, from: recentFrom.toISOString() };
        const last = Math.max(next.last[db] ?? 0, r.top, top ?? 0);
        next.last[db] = last;
        if (first && recentFrom > start)
          next.back[db] = { row: last + 1, before: recentFrom.toISOString() };
      }
    }
    // Further back: what a first read left (never on that first read itself), or else rows before
    // the recent days a reader asks for, each at most `limits.back` rows a read.
    const back = first ? undefined : cursor.back[db];
    if (back) {
      const r = await readDown(
        read,
        { since: start, before: new Date(back.before), below: back.row, until: ctx.now },
        { max: store.limits.back }
      );
      take(r);
      if (r.failed) fail(r.failed);
      if (r.complete) delete next.back[db];
      else if (r.low !== null) next.back[db] = { ...back, row: r.low };
    } else if (whole && from && from < recent) {
      const r = await readDown(
        read,
        { since: from, before: recent, until: ctx.now },
        { max: store.limits.back }
      );
      take(r);
      if (r.failed) fail(r.failed);
      else if (r.complete) reached[db] = { top: whole.top, from: from.toISOString() };
    }
  }

  /** Alerts: rows after the cursor, and from `from` (or two days back at first) oldest first. */
  async function readAlertsStore(
    db: Db,
    store: Store,
    read: (o: ReadOptions) => Promise<ReadResult>,
    take: (r: { messages: Msg[]; held: HeldRow[] }) => void,
    fail: (reason: Extract<ReadResult, { ok: false }>['reason']) => void
  ): Promise<void> {
    const after = cursor.last[db];
    const back = after === undefined ? earlier(store.start(ctx.now), from) : from;
    const reads: ReadOptions[] = [
      after === undefined ? null : { after, limit: store.limits.after, until: ctx.now },
      back ? { since: back, limit: store.limits.back, until: ctx.now } : null
    ].filter((opts) => opts !== null);
    const results = await Promise.all(reads.map(async (o) => ({ o, r: await read(o) })));
    for (const { o, r } of results) {
      if (!r.ok) {
        fail(r.reason);
        continue;
      }
      take(r);
      next.last[db] = Math.max(next.last[db] ?? 0, r.last);
      // Oldest first from `back`: every row dated from it up to the last row read was seen.
      if (o.since) reached[db] = { top: r.last, from: o.since.toISOString() };
    }
  }

  ctx.cursor(saveCursor(next));
  await noteChatReads(apps, contactsRead, ctx.now).catch((e: unknown) =>
    console.error('uuli: noting how the chat apps were read failed', e)
  );
  covered?.((event) => {
    const at = rowOf(event);
    const reach = at ? reached[at.db] : undefined;
    return at !== null && reach !== undefined && at.row <= reach.top && event.at >= reach.from;
  });
  const seen = ctx.now.toISOString();
  const events = [...found.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((m) => messageEvent(m, seen));
  // After the messages, so the people the cards join are in memory when the processor reads them.
  yield* events;
  const logged = await (await memory()).events({ sources: [ID], kinds: [CARD] });
  const cards = cardEvents(contacts, events, seen, new Set(logged.map((e) => cardOf(e.id))));
  await dropOutdatedCards(logged, cards);
  yield* cards;
}

const earlier = (a: Date, b: Date | undefined): Date => (b && b < a ? b : a);
const later = (a: Date, b: Date): Date => (b > a ? b : a);

/** The feature each database needs on this system: Messages and WhatsApp are the Mac's apps. */
const NEEDS: Record<Db, FeatureId> = {
  imessage: 'imessage',
  whatsapp: 'whatsapp',
  alert: 'alerts'
};

/** The newest row in a database now, or null when it cannot be read. */
async function newestRow(home: string, db: Db): Promise<number | null> {
  if (!available('messages') || !available(NEEDS[db])) return null;
  if (db === 'alert' && os === 'win32') return windowsAlertCursor(home);
  const store = STORES[db];
  const path = join(home, store.path);
  if (!existsSync(path)) return null;
  const r = await runFile(
    '/usr/bin/sqlite3',
    ['-readonly', `file:${encodeURI(path)}?mode=ro`, store.newest],
    { timeoutMs: 15_000 }
  );
  return r.ok ? Number(r.stdout.trim()) || 0 : null;
}

/** `last` with each of `dbs` moved to its newest row, never back. One that cannot be read stays. */
async function toNewest(home: string, last: Rows, dbs: Db[]): Promise<Rows> {
  const next = { ...last };
  await Promise.all(
    dbs.map(async (db) => {
      const newest = await newestRow(home, db);
      if (newest !== null) next[db] = Math.max(last[db] ?? 0, newest);
    })
  );
  return next;
}

/**
 * `since` with every database, read or not, moved to its newest row and nothing held. Floors are
 * raised with it (`floors.ts`); `cursorNow` moves only the databases already read.
 */
export async function newestCursor(home: string, since: string | undefined): Promise<string> {
  const was = parseCursor(since);
  return saveCursor({ last: await toNewest(home, was.last, DBS), held: {}, back: was.back });
}

// A `RereadSource` and `JumpableSource`, checked where `readSource` and `jumpSource` take it,
// since this file must not import `read.ts`.
export const messagesSource = {
  id: ID,
  reads: 'Messages, WhatsApp and chat alerts as they arrive, with your yes',
  runs: { everyMinutes: 2 },
  read: (ctx: ReadContext, since?: string) => readMessages(ctx, since, undefined),
  readFrom: (
    ctx: ReadContext,
    since: string | undefined,
    from: Date,
    covered: (covers: (event: UuliEvent) => boolean) => void
  ) => readMessages(ctx, since, from, covered),
  /**
   * A held row is not passed: the read that held it has not logged it. Nor is a row a first read
   * left to read further back.
   */
  passed(saved: string, event: UuliEvent): boolean {
    const at = rowOf(event);
    if (!at) return false;
    const cursor = parseCursor(saved);
    const last = cursor.last[at.db];
    const held = cursor.held[at.db]?.some((h) => h.row === at.row) ?? false;
    const back = stillBack(cursor, at.db, at.row, event.at);
    return last !== undefined && at.row <= last && !held && !back;
  },
  /**
   * Each database already read moves to its newest row; a held row still in the future stays.
   * With "Messages and chats" off no store is opened (hard rule 2); turning it on jumps first
   * (`setReads`), so the time it was off is never read.
   */
  async cursorNow(ctx: ReadContext, since: string): Promise<string> {
    if (ctx.switches.messages !== true) return since;
    const cursor = parseCursor(since);
    const now = ctx.now.toISOString();
    const held = Object.fromEntries(
      Object.entries(cursor.held).map(([db, rows]) => [db, rows?.filter((h) => h.at > now)])
    );
    const last = await toNewest(
      ctx.home,
      cursor.last,
      DBS.filter((db) => cursor.last[db] !== undefined)
    );
    return saveCursor({ last, held, back: cursor.back });
  }
};

/**
 * Where a messages read must start so every active text reader gets unprocessed text: a year back
 * with no cursor, else the earliest message after its cursor. Null when all are caught up.
 * `source` names another source of messages (`mail`).
 */
export async function messagesFrom(
  readers: CoreProcessor[],
  now: Date,
  source: string = ID
): Promise<Date | null> {
  const mem = await memory();
  let start: Date | null = null;
  let after: number | undefined;
  for (const reader of readers) {
    if (!(await reader.active(now))) continue;
    const seq = await processorCursor(reader.id);
    if (seq === null) start = YEAR_AGO(now);
    else after = Math.min(after ?? seq, seq);
  }
  if (after === undefined) return start;
  // Pending ranges overlap. The oldest cursor covers them all, and only the earliest date is
  // needed, even if the log holds a year of unprocessed messages.
  const { rows } = await mem.db.query<{ first: Date | null }>(
    `select min(at) as first from events
     where seq > $1 and (source = $2 or starts_with(source, $2 || '.'))`,
    [after, source]
  );
  const first = rows[0].first;
  return first && (!start || first < start) ? first : start;
}
