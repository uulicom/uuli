// The messaging readers: Messages, WhatsApp, and the alerts other chat apps
// (Slack, Teams, Discord, Signal) leave in Notification Center. Each reads the
// app's own database on this Mac, read-only, and only when the user turned on
// messages. Text is returned to the caller, which guards it;
// nothing here stores or sends anything. On Windows only the chat app alerts
// are read, from Windows' own notification store.
//
// Every reader takes the home folder, so the environment creator can point it
// at a synthetic person's home instead of the real one.
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { available, os, queryRows, withCopy } from '@uuli/platform';
import { run } from '../util/exec.ts';
import { exists } from '../util/fs.ts';
import { isDict, parsePlistXml, type PlistValue } from '../util/plist.ts';
import { CHROMIUM_EPOCH_OFFSET } from '../scanners/browser.ts';
import { APPLE_EPOCH_OFFSET, type Row } from '../util/sqlite.ts';

/** One message, from any app, in one shape. */
export interface Msg {
  /** The app it came from, as people say it: 'Messages', 'WhatsApp', 'Slack'. */
  app: string;
  /** Stable across sweeps: `<source>:<row id>`. */
  id: string;
  /** When it was sent or delivered, ISO 8601. */
  at: string;
  fromMe: boolean;
  /** A stable key for the conversation within its app. */
  conversation: string;
  /** The group's name, or the other person's name when Contacts knows it. */
  conversationName?: string;
  group: boolean;
  /** Who sent it, when it was not the user and the name is known. */
  sender?: string;
  /** The identified sender in a group thread, when its database gives a separate handle. */
  senderHandle?: string;
  text: string;
  /** The message this one answers, when the app records it (an inline reply in Messages). */
  replyTo?: string;
  /** A mail's subject (Mail only). */
  subject?: string;
  /** A mail sent to a list or by an automated sender (Mail only): it names no person. */
  bulk?: boolean;
  /** A mail's attachments by file name, never read (Mail only). */
  attachments?: string[];
  /**
   * How a received mail reached the user (Mail only): `to` when they are on its To line, `cc` when
   * only copied, `none` when on neither (a Bcc or a list address). `group` says it also went to
   * others. Only `to` can make it an ask of theirs.
   */
  addressed?: 'to' | 'cc' | 'none';
  /**
   * The sender is in the user's Contacts, matched by their address or number, never by a name:
   * Mail, Messages, and a WhatsApp one-to-one (by the number in its chat id).
   */
  contact?: boolean;
}

/** A message read but dated after the read's end: its row, and when its time comes. */
export interface HeldRow {
  row: number;
  at: string;
}

export type ReadResult =
  | {
      ok: true;
      messages: Msg[];
      /** The highest row read, held rows included, for the next sweep's cursor. */
      last: number;
      /** The messages read but dated after `until`, oldest first, to read again by `rows`. */
      held: HeldRow[];
      /** The lowest row read, when any was (Messages and WhatsApp): where the next batch goes below. */
      low?: number;
      /** How many rows the query gave, empty ones too: fewer than `limit` means none was left. */
      count?: number;
    }
  | { ok: false; reason: 'missing' | 'denied' | 'other' };

export interface ReadOptions {
  /** Only rows after this one (the sweep cursor). */
  after?: number;
  /** Only these rows, in place of `after`: held rows read again once their time comes. */
  rows?: number[];
  /** Only messages at or after this time. */
  since?: Date;
  /**
   * Only messages at or before this time, so a read at a past day sees nothing after it. A row
   * dated after it is still read: it counts toward `limit` and `last`, and comes back in `held`,
   * since an app numbers rows by thread, not by date, and the cursor must not stop behind it.
   */
  until?: Date;
  /** At most this many, oldest first (newest first with `newestFirst`). */
  limit?: number;
  /**
   * Newest row first (Messages and WhatsApp only), so a read that stops at `limit` has read the
   * recent rows, never only the oldest. `readDown` reads this way in batches.
   */
  newestFirst?: boolean;
  /** Only rows below this one: the next batch of a newest-first read. */
  below?: number;
  /** Only messages before this time: a look further back stops where the last one began. */
  before?: Date;
  /**
   * Rows after this one whatever their date: rows above a cursor are new, even dated long ago, so
   * a cursor moved to the newest row read skips none of them.
   */
  orAfter?: number;
}

/** Which rows a query reads: `rows` when given, else those after `after` (and below `below`). */
function rowsWhere(column: string, opts: ReadOptions): string {
  if (opts.rows) return `${column} in (${opts.rows.map((r) => Math.floor(r)).join(',')})`;
  const below = opts.below === undefined ? '' : ` and ${column} < ${Math.floor(opts.below)}`;
  return `${column} > ${Math.floor(opts.after ?? 0)}${below}`;
}

/**
 * The time part of a query: from `since` (and before `before`), or any row after `orAfter`.
 * `at` turns a time into the database's own count.
 */
function timeWhere(row: string, date: string, opts: ReadOptions, at: (d: Date) => number): string {
  const since = `${date} >= ${opts.since ? at(opts.since) : 0}`;
  const before = opts.before ? ` and ${date} < ${at(opts.before)}` : '';
  const newer = opts.orAfter === undefined ? '' : ` or ${row} > ${Math.floor(opts.orAfter)}`;
  return `((${since}${before})${newer})`;
}

/** The order rows are read in, and how many. */
const orderLimit = (row: string, opts: ReadOptions, fallback: number) =>
  `order by ${row}${opts.newestFirst ? ' desc' : ''} limit ${Math.floor(opts.limit ?? fallback)}`;

/** The rows a query gave, as a read result's `low` and `count`. */
function span(rows: Row[], id: string): { low?: number; count: number } {
  const ids = rows.map((r) => Number(r[id]));
  return { ...(ids.length ? { low: Math.min(...ids) } : {}), count: rows.length };
}

/** At most this many rows in one query of a newest-first read, each with its own time limit. */
export const BATCH_ROWS = 20_000;

/** What `readDown` read: every message, the held rows, and how far it got. */
export interface ReadDown {
  messages: Msg[];
  held: HeldRow[];
  /** The highest row read, or 0 with none. */
  top: number;
  /** The lowest row read, or null with none: everything from it up to `top` was read. */
  low: number | null;
  /** No row in its range was left: fewer than a batch came back before `max`. */
  complete: boolean;
  /** Why a batch failed: the rows above `low` were still read. */
  failed?: Extract<ReadResult, { ok: false }>['reason'];
}

/**
 * Reads newest first in batches of at most `batch` rows, each its own query under its own time
 * limit, each batch below the last, until none is left or `max` rows were read. A failed batch
 * stops it and keeps what the batches before it read, so no row between is skipped.
 */
export async function readDown(
  read: (opts: ReadOptions) => Promise<ReadResult>,
  opts: Omit<ReadOptions, 'newestFirst' | 'limit' | 'rows' | 'after'>,
  limits: { batch?: number; max?: number } = {}
): Promise<ReadDown> {
  const batch = limits.batch ?? BATCH_ROWS;
  const max = limits.max ?? Infinity;
  const out: ReadDown = { messages: [], held: [], top: 0, low: null, complete: false };
  let below = opts.below;
  let count = 0;
  for (;;) {
    const size = Math.min(batch, max - count);
    if (size <= 0) return out;
    const r = await read({ ...opts, newestFirst: true, below, limit: size });
    if (!r.ok) return { ...out, failed: r.reason };
    out.messages.push(...r.messages);
    out.held.push(...r.held);
    const n = r.count ?? 0;
    count += n;
    if (r.low !== undefined) {
      out.top = Math.max(out.top, r.last);
      out.low = r.low;
      below = r.low;
    }
    if (n < size || r.low === undefined) return { ...out, complete: true };
  }
}

/**
 * The messages at or before `until`, and the rest as held rows, oldest first. Each id is
 * `<source>:<row>`. Done in code, not in the query, so a row dated later is still counted read.
 */
function holdLater(messages: Msg[], until: Date | undefined): { messages: Msg[]; held: HeldRow[] } {
  if (!until) return { messages, held: [] };
  const end = until.toISOString();
  const held = messages
    .filter((m) => m.at > end)
    .map((m) => ({ row: Number(m.id.slice(m.id.indexOf(':') + 1)), at: m.at }))
    .sort((a, b) => a.at.localeCompare(b.at));
  return { messages: messages.filter((m) => m.at <= end), held };
}

/** Queries a live database read-only (its WAL included), so the newest rows are seen. */
async function queryLive(
  path: string,
  sql: string,
  timeoutMs = 60_000
): Promise<Row[] | 'denied' | null> {
  const r = await queryRows(path, sql, { timeoutMs });
  if (!r.ok) {
    if (/authori[sz]ation denied|unable to open|operation not permitted/i.test(r.error))
      return 'denied';
    return null;
  }
  return r.rows;
}

const appleTime = (v: unknown): Date => {
  const n = Number(v);
  // Messages keeps nanoseconds since 2001 on new Macs and seconds on old ones.
  const seconds = n > 1e12 ? n / 1e9 : n;
  return new Date((seconds + APPLE_EPOCH_OFFSET) * 1000);
};
const appleSeconds = (d: Date) => d.getTime() / 1000 - APPLE_EPOCH_OFFSET;

const tidy = (s: string) => s.replace(/[￼�​]/g, '').replace(/\s+/g, ' ').trim();

/**
 * The text inside a Messages `attributedBody`: an NSAttributedString in Apple's
 * typedstream format. The string follows the class name `NSString`, five bytes
 * of header, then a length (one byte, or 0x81 and two bytes, or 0x82 and four).
 */
export function attributedText(hex: string): string | null {
  if (!hex) return null;
  const buf = Buffer.from(hex, 'hex');
  const at = buf.indexOf('NSString');
  if (at < 0) return null;
  let i = at + 'NSString'.length + 5;
  if (i >= buf.length) return null;
  let len = buf[i];
  i += 1;
  if (len === 0x81) {
    len = buf.readUInt16LE(i);
    i += 2;
  } else if (len === 0x82) {
    len = buf.readUInt32LE(i);
    i += 4;
  }
  if (i + len > buf.length) return null;
  return buf.subarray(i, i + len).toString('utf8');
}

/**
 * The servers a chat app puts after a phone number for a chat with one person: WhatsApp's on the
 * Mac, and the one its web client uses. Without its server the handle is the number.
 */
const PHONE_SERVERS = ['@s.whatsapp.net', '@c.us'];

/** The handle lower-cased, with no space around it and no phone server after it. */
function bare(handle: string): string {
  const h = handle.trim().toLowerCase();
  const server = PHONE_SERVERS.find((s) => h.endsWith(s));
  return server ? h.slice(0, -server.length) : h;
}

/**
 * Phone numbers by their last ten digits, emails lower-cased: how Contacts and chats meet. A
 * WhatsApp chat with one person is their phone number, so it meets their Messages chat too.
 */
export function handleKey(handle: string): string {
  const phone = bare(handle);
  if (phone.includes('@')) return phone;
  const digits = phone.replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** The characters a phone number is written with besides its digits. */
const PHONE_FORMATTING = /[\s+\-.()]/g;

/**
 * The fewest digits a handle needs to be a phone number. Shorter runs are short codes, or digits
 * inside a name ("Shop2", "Q3 2025"), and two different senders would share them.
 */
const PHONE_MIN_DIGITS = 7;

/**
 * The key that links a handle to a person, `phone:<its last ten digits>` or `email:<address>`,
 * or null when the handle is neither. A handle is a phone number only when, without its phone
 * server and the spaces, `+`, `-`, `.` and brackets numbers are written with, it is all digits,
 * at least `PHONE_MIN_DIGITS` of them. So a name, a business chat, an app's chat name or a
 * vanity number ("1-800-FLOWERS") links to no one: two people merge only on a real shared
 * handle or the user's yes.
 */
export function identityKey(handle: string): string | null {
  const key = handleKey(handle);
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(key)) return `email:${key}`;
  const digits = bare(handle).replace(PHONE_FORMATTING, '');
  return /^\d+$/.test(digits) && digits.length >= PHONE_MIN_DIGITS ? `phone:${key}` : null;
}

/** What Contacts says about one phone number or email address. */
export interface Contact {
  name: string;
  /**
   * The card it is on: 12 hex of the sha1 of `<database>:<row>`. A card's row never changes, so
   * one card has one hash on every read.
   */
  card: string;
}

/**
 * How a read of Contacts went: `read` found cards, `empty` found none on this Mac, `denied` was
 * refused, `unreadable` failed, `missing` has no Contacts here (Windows, or never opened).
 */
export type ContactsRead = 'read' | 'empty' | 'denied' | 'unreadable' | 'missing';

/** Names and cards for phone numbers and email addresses (`loadContacts`), dropping how it went. */
export async function loadContacts(home: string): Promise<Map<string, Contact>> {
  return (await readContacts(home)).contacts;
}

/**
 * Names and cards for phone numbers and email addresses (by `handleKey`), from every Contacts
 * source on this Mac, and how the read went, so a Mac whose cards are elsewhere is said, not
 * silent. A handle on multiple cards prefers a given and family name. Ties use database path and row, so the answer is the
 * same on every read whatever order the files and rows come in.
 */
export async function readContacts(
  home: string
): Promise<{ contacts: Map<string, Contact>; state: ContactsRead }> {
  const contacts = new Map<string, Contact>();
  if (!available('contacts')) return { contacts, state: 'missing' };
  const root = join(home, 'Library/Application Support/AddressBook');
  if (!(await exists(root))) return { contacts, state: 'missing' };
  const r = await run(
    '/usr/bin/find',
    [root, '-name', 'AddressBook-v22.abcddb', '-maxdepth', '3'],
    {
      timeoutMs: 10_000
    }
  );
  if (!r.ok && !r.stdout.trim())
    return {
      contacts,
      state: /not permitted|permission denied/i.test(r.stderr) ? 'denied' : 'unreadable'
    };
  const fullNames = new Set<string>();
  const dbs = r.stdout.split('\n').filter(Boolean).sort();
  let refused = false;
  let failed = false;
  for (const db of dbs) {
    const person = `coalesce(nullif(trim(coalesce(r.ZFIRSTNAME,'') || ' ' || coalesce(r.ZLASTNAME,'')), ''), r.ZORGANIZATION)`;
    const full =
      "length(trim(coalesce(r.ZFIRSTNAME,''))) > 0 and length(trim(coalesce(r.ZLASTNAME,''))) > 0";
    const rows = await queryLive(
      db,
      `select ${full} as full_name, ${person} as name, p.ZFULLNUMBER as h, r.Z_PK as pk from ZABCDPHONENUMBER p join ZABCDRECORD r on r.Z_PK = p.ZOWNER
       union all
       select ${full} as full_name, ${person} as name, e.ZADDRESS as h, r.Z_PK as pk from ZABCDEMAILADDRESS e join ZABCDRECORD r on r.Z_PK = e.ZOWNER
       order by pk, h`,
      20_000
    );
    if (!Array.isArray(rows)) {
      if (rows === 'denied') refused = true;
      else failed = true;
      continue;
    }
    for (const row of rows) {
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      const h = typeof row.h === 'string' ? handleKey(row.h) : '';
      if (!name || !h || (contacts.has(h) && (!Number(row.full_name) || fullNames.has(h))))
        continue;
      if (Number(row.full_name)) fullNames.add(h);
      const card = createHash('sha1')
        .update(`${db}:${String(row.pk)}`)
        .digest('hex')
        .slice(0, 12);
      contacts.set(h, { name, card });
    }
  }
  const state = contacts.size ? 'read' : refused ? 'denied' : failed ? 'unreadable' : 'empty';
  return { contacts, state };
}

/** One of the user's own addresses, from their own card in Contacts. */
export interface OwnAddress {
  /** Contacts' label in words: "Home", "Work", or the person's own ("PO Box", "Studio"). */
  label: string;
  street: string;
  city: string;
  region: string;
  postcode: string;
  country: string;
  /** ISO country code, lower case, when Contacts has it ("us"). */
  countryCode: string;
}

/** Contacts' stored label ("_$!<Home>!$_") in words ("Home"). */
export function contactLabel(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  const m = /^_\$!<(.+)>!\$_$/.exec(s);
  return (m ? m[1] : s).trim() || 'Other';
}

/**
 * The postal addresses on the user's own card: the card whose first and last name
 * are the Mac account's full name, in every Contacts source. For the life buckets: which address
 * goes with which part of their life.
 */
export async function readOwnAddresses(home: string, fullName: string): Promise<OwnAddress[]> {
  const words = fullName.trim().toLowerCase().split(/\s+/);
  if (!available('contacts') || words.length < 2) return [];
  const [first, last] = [words[0], words[words.length - 1]];
  const root = join(home, 'Library/Application Support/AddressBook');
  const r = await run(
    '/usr/bin/find',
    [root, '-name', 'AddressBook-v22.abcddb', '-maxdepth', '3'],
    {
      timeoutMs: 10_000
    }
  );
  const dbs = r.ok ? r.stdout.split('\n').filter(Boolean) : [];
  const out: OwnAddress[] = [];
  const seen = new Set<string>();
  const esc = (t: string) => t.replace(/'/g, "''");
  for (const db of dbs) {
    const rows = await queryLive(
      db,
      `select a.ZLABEL as label, a.ZSTREET as street, a.ZCITY as city, a.ZSTATE as region,
              a.ZZIPCODE as postcode, a.ZCOUNTRYNAME as country, a.ZCOUNTRYCODE as cc
       from ZABCDPOSTALADDRESS a join ZABCDRECORD r on r.Z_PK = a.ZOWNER
       where lower(trim(r.ZFIRSTNAME)) = '${esc(first)}' and lower(trim(r.ZLASTNAME)) = '${esc(last)}'`,
      20_000
    );
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const str = (k: string) => (typeof row[k] === 'string' ? (row[k] as string).trim() : '');
      const a: OwnAddress = {
        label: contactLabel(row.label),
        street: str('street').replace(/\s*\n\s*/g, ', '),
        city: str('city'),
        region: str('region'),
        postcode: str('postcode'),
        country: str('country'),
        countryCode: str('cc').toLowerCase()
      };
      const key = [a.label, a.street, a.city].join('|').toLowerCase();
      if ((a.street || a.city) && !seen.has(key)) {
        seen.add(key);
        out.push(a);
      }
    }
  }
  return out;
}

export const IMESSAGE_DB = 'Library/Messages/chat.db';
export const WHATSAPP_DB =
  'Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite';
export const NOTIFICATIONS_DB = 'Library/Group Containers/group.com.apple.usernoted/db2/db';

/** Messages (iMessage and SMS). Reactions, edits and system rows are left out. */
export async function readIMessage(
  home: string,
  opts: ReadOptions = {},
  contacts?: Map<string, Contact>
): Promise<ReadResult> {
  const db = join(home, IMESSAGE_DB);
  if (!available('imessage') || !(await exists(db))) return { ok: false, reason: 'missing' };
  const nanos = (d: Date) => Math.floor(appleSeconds(d) * 1e9);
  const rows = await queryLive(
    db,
    `select m.ROWID as id, m.date as d, m.is_from_me as me, m.text as t,
            case when m.text is null or m.text = '' then hex(m.attributedBody) end as ab,
            h.id as handle, c.chat_identifier as chat, c.display_name as gname, c.style as style,
            r.ROWID as rto
     from message m
     left join handle h on h.ROWID = m.handle_id
     left join message r on r.guid = m.thread_originator_guid
     left join chat_message_join j on j.message_id = m.ROWID
     left join chat c on c.ROWID = j.chat_id
     where ${rowsWhere('m.ROWID', opts)} and ${timeWhere('m.ROWID', 'm.date', opts, nanos)}
       and m.associated_message_type = 0 and m.item_type = 0
     ${orderLimit('m.ROWID', opts, 5000)}`
  );
  if (rows === 'denied') return { ok: false, reason: 'denied' };
  if (!rows) return { ok: false, reason: 'other' };
  const out: Msg[] = [];
  let last = opts.after ?? 0;
  for (const r of rows) {
    last = Math.max(last, Number(r.id));
    const text = tidy(String(r.t ?? '') || attributedText(String(r.ab ?? '')) || '');
    if (!text) continue;
    const group = Number(r.style) === 43;
    const chat = String(r.chat ?? r.handle ?? 'unknown');
    const handle = typeof r.handle === 'string' ? r.handle : '';
    const person = handle ? contacts?.get(handleKey(handle))?.name : undefined;
    const other = group ? undefined : contacts?.get(handleKey(chat))?.name;
    out.push({
      app: 'Messages',
      id: `imessage:${r.id}`,
      at: appleTime(r.d).toISOString(),
      fromMe: Number(r.me) === 1,
      conversation: chat,
      conversationName: group ? String(r.gname ?? '') || undefined : other,
      group,
      sender: Number(r.me) === 1 ? undefined : person,
      ...(group && Number(r.me) !== 1 && person && identityKey(handle)
        ? { senderHandle: handle }
        : {}),
      ...(Number(r.me) !== 1 && (person || other) ? { contact: true } : {}),
      text,
      replyTo: r.rto ? `imessage:${r.rto}` : undefined
    });
  }
  return { ok: true, last, ...holdLater(out, opts.until), ...span(rows, 'id') };
}

/** WhatsApp for Mac: text messages only. */
export async function readWhatsApp(
  home: string,
  opts: ReadOptions = {},
  contacts?: Map<string, Contact>
): Promise<ReadResult> {
  const db = join(home, WHATSAPP_DB);
  if (!available('whatsapp') || !(await exists(db))) return { ok: false, reason: 'missing' };
  const rows = await queryLive(
    db,
    `select m.Z_PK as id, m.ZMESSAGEDATE as d, m.ZISFROMME as me, m.ZTEXT as t, m.ZPUSHNAME as push,
            s.ZCONTACTJID as chat, s.ZPARTNERNAME as name, s.ZSESSIONTYPE as type, g.ZCONTACTNAME as member
     from ZWAMESSAGE m
     join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
     left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
     where ${rowsWhere('m.Z_PK', opts)} and ${timeWhere('m.Z_PK', 'm.ZMESSAGEDATE', opts, appleSeconds)}
       and m.ZTEXT is not null and m.ZMESSAGETYPE = 0
     ${orderLimit('m.Z_PK', opts, 5000)}`
  );
  if (rows === 'denied') return { ok: false, reason: 'denied' };
  if (!rows) return { ok: false, reason: 'other' };
  const out: Msg[] = [];
  let last = opts.after ?? 0;
  for (const r of rows) {
    last = Math.max(last, Number(r.id));
    const text = tidy(String(r.t ?? ''));
    if (!text) continue;
    const group = Number(r.type) === 1;
    const me = Number(r.me) === 1;
    // A one-to-one's chat id is the number then "@s.whatsapp.net": the number is the handle.
    const known =
      !group && identityKey(String(r.chat ?? ''))
        ? contacts?.get(handleKey(String(r.chat)))
        : undefined;
    out.push({
      app: 'WhatsApp',
      id: `whatsapp:${r.id}`,
      at: appleTime(r.d).toISOString(),
      fromMe: me,
      conversation: String(r.chat ?? 'unknown'),
      conversationName: known?.name ?? (String(r.name ?? '') || undefined),
      group,
      sender: me
        ? undefined
        : group
          ? String(r.member ?? r.push ?? '') || undefined
          : (known?.name ?? (String(r.name ?? '') || undefined)),
      ...(!me && known ? { contact: true } : {}),
      text
    });
  }
  return { ok: true, last, ...holdLater(out, opts.until), ...span(rows, 'id') };
}

/**
 * Chat apps whose alerts Uuli reads from Notification Center, by bundle id.
 * Messages and WhatsApp are read from their own databases instead, and Mail from
 * its own store with its own switch (`../mail/read.ts`), never its alerts.
 */
export const ALERT_APPS: Record<string, string> = {
  'com.tinyspeck.slackmacgap': 'Slack',
  'com.microsoft.teams2': 'Teams',
  'com.microsoft.teams': 'Teams',
  'com.hnc.discord': 'Discord',
  'org.whispersystems.signal-desktop': 'Signal',
  'ru.keepcoder.telegram': 'Telegram',
  'org.telegram.desktop': 'Telegram',
  'com.facebook.archon': 'Messenger',
  'us.zoom.xos': 'Zoom',
  'com.linear': 'Linear',
  'com.github.githubclient': 'GitHub'
};

const str = (v: PlistValue | undefined) => (typeof v === 'string' ? v : '');

/** One alert's title, subtitle and body, from its binary plist. */
async function alertParts(
  file: string
): Promise<{ title: string; subtitle: string; body: string } | null> {
  const r = await run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', file], {
    timeoutMs: 10_000
  });
  if (!r.ok) return null;
  const v = parsePlistXml(r.stdout);
  if (!isDict(v) || !isDict(v.req)) return null;
  return { title: str(v.req.titl), subtitle: str(v.req.subt), body: str(v.req.body) };
}

/** One alert as a message, the same on every system; null when it has no body. */
export function alertMessage(a: {
  id: unknown;
  app: string;
  at: Date;
  title: string;
  subtitle: string;
  body: string;
}): Msg | null {
  const text = tidy(a.body);
  if (!text) return null;
  // Slack: the title is "Sender" for a DM, or "#channel" with "Sender" in the subtitle. Some
  // setups put the workspace in the title instead, with "#channel" or a DM's sender in the
  // subtitle and, in a channel, the author at the start of the body.
  const where = tidy(a.title);
  const sub = tidy(a.subtitle);
  // The subtitle is the place, inside the workspace the title names: each channel and each sender
  // there is a conversation of its own, never one for the whole workspace.
  const inside = !!sub && !!where && !where.startsWith('#');
  const channel = inside && sub.startsWith('#');
  const who = channel ? '' : sub || where;
  return {
    app: a.app,
    id: `alert:${a.id}`,
    at: a.at.toISOString(),
    fromMe: false,
    conversation: inside ? `${a.app}:${where}:${sub}` : `${a.app}:${where}`,
    conversationName: (inside ? `${sub} (${where})` : where) || undefined,
    group: where.startsWith('#') || !!a.subtitle,
    sender: who || undefined,
    text
  };
}

/**
 * Alerts from chat apps (Slack, Teams, Discord, Signal...). macOS keeps only the
 * recent ones, so the watcher reads them as they come. The title is usually the
 * sender or the channel; the body is the message. Windows: `readWindowsAlerts`.
 */
export async function readAlerts(home: string, opts: ReadOptions = {}): Promise<ReadResult> {
  if (os === 'win32') return readWindowsAlerts(home, opts);
  const db = join(home, NOTIFICATIONS_DB);
  if (!available('alerts') || !(await exists(db))) return { ok: false, reason: 'missing' };
  const ids = Object.keys(ALERT_APPS)
    .map((b) => `'${b}'`)
    .join(',');
  const since = opts.since ? appleSeconds(opts.since) : 0;
  const rows = await queryLive(
    db,
    `select r.rec_id as id, lower(a.identifier) as app, r.delivered_date as d, hex(r.data) as data
     from record r join app a on a.app_id = r.app_id
     where ${rowsWhere('r.rec_id', opts)} and coalesce(r.delivered_date, 0) >= ${since}
       and lower(a.identifier) in (${ids.toLowerCase()})
     order by r.rec_id limit ${Math.floor(opts.limit ?? 1000)}`
  );
  if (rows === 'denied') return { ok: false, reason: 'denied' };
  if (!rows) return { ok: false, reason: 'other' };
  const dir = await mkdtemp(join(tmpdir(), 'uuli-alerts-'));
  const out: Msg[] = [];
  let last = opts.after ?? 0;
  const appBy = Object.fromEntries(
    Object.entries(ALERT_APPS).map(([k, v]) => [k.toLowerCase(), v])
  );
  try {
    for (const r of rows) {
      last = Math.max(last, Number(r.id));
      const file = join(dir, `${r.id}.plist`);
      await writeFile(file, Buffer.from(String(r.data ?? ''), 'hex'));
      const parts = await alertParts(file);
      if (!parts) continue;
      const app = appBy[String(r.app)] ?? 'an app';
      const msg = alertMessage({ id: r.id, app, at: appleTime(r.d), ...parts });
      if (msg) out.push(msg);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { ok: true, last, ...holdLater(out, opts.until) };
}

// ---------------------------------------------------------------------------
// Chat app alerts on Windows

/** Windows' notification store, under %LOCALAPPDATA%, which is AppData\Local in the home folder. */
export const WINDOWS_NOTIFICATIONS_DB =
  'AppData/Local/Microsoft/Windows/Notifications/wpndatabase.db';

/**
 * The same chat apps as `ALERT_APPS`, by the app id Windows files their alerts under. Slack (Store),
 * the new Teams, Discord and Zoom were seen on a PC; the rest follow their installer's naming rule
 * unverified. A wrong id matches nothing, so nothing is read.
 */
export const WINDOWS_ALERT_APPS: Record<string, string> = {
  'com.tinyspeck.slackdesktop_8yrtsj140pw4g!Slack': 'Slack',
  'com.squirrel.slack.slack': 'Slack',
  'MSTeams_8wekyb3d8bbwe!MSTeams': 'Teams',
  'com.squirrel.Teams.Teams': 'Teams',
  'com.squirrel.Discord.Discord': 'Discord',
  'org.whispersystems.signal-desktop': 'Signal',
  'Telegram.TelegramDesktop': 'Telegram',
  'FACEBOOK.317180B0BB486_8xx8rvfyw5nnt!App': 'Messenger',
  'zoom.us.Zoom Video Meetings': 'Zoom',
  'com.linear': 'Linear',
  'com.squirrel.GitHubDesktop.GitHubDesktop': 'GitHub'
};

/** Windows counts time in 100-nanosecond ticks from 1601-01-01, the epoch Chromium counts from. */
const TICKS_PER_MS = 10_000n;
const TICKS_TO_1970 = BigInt(CHROMIUM_EPOCH_OFFSET) * 1000n * TICKS_PER_MS;

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** XML text as it reads: character data unwrapped, entities and character references decoded. */
function xmlText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
      if (ref[0] !== '#') return XML_ENTITIES[ref] ?? whole;
      const code =
        ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
}

/**
 * The lines a toast shows: the `text` elements of its first `binding`, in order. The attribution
 * line (`placement="attribution"`) names the app, not the message, so it is left out, as are the
 * toast's attributes, images and buttons: only what the Mac reads (a title and a body) is kept.
 */
export function toastLines(xml: string): string[] {
  const binding = /<binding\b[^>]*>([\s\S]*?)<\/binding>/.exec(xml);
  if (!binding) return [];
  const lines: string[] = [];
  for (const m of binding[1].matchAll(/<text\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text>)/g)) {
    if (/\bplacement\s*=/.test(m[1])) continue;
    lines.push(xmlText(m[2] ?? ''));
  }
  return lines;
}

type Failed = Extract<ReadResult, { ok: false }>;

/**
 * Rows from the notification store, queried on a copy taken with its WAL and journal: Windows'
 * notification service holds the live file, and opening it in place, even read-only, could
 * touch its shared-memory file or meet its lock. The Mac reads its store in place.
 */
async function queryNotifications(home: string, sql: string): Promise<Row[] | Failed> {
  const r = await withCopy(join(home, WINDOWS_NOTIFICATIONS_DB), (copy) =>
    queryRows(copy, sql, { timeoutMs: 60_000 })
  );
  if (!r.ok) return { ok: false, reason: r.reason };
  return r.value.ok ? r.value.rows : { ok: false, reason: 'other' };
}

/**
 * Chat app alerts on Windows, from the toasts in Windows' notification store. Each is the same
 * message the Mac makes from its alerts: the first line is the title, the lines after it the
 * body. Windows keeps only the toasts still in the notification centre, so the watcher reads them
 * as they come.
 */
export async function readWindowsAlerts(home: string, opts: ReadOptions = {}): Promise<ReadResult> {
  if (!available('alerts')) return { ok: false, reason: 'missing' };
  const ids = Object.keys(WINDOWS_ALERT_APPS)
    .map((a) => `'${a.toLowerCase()}'`)
    .join(',');
  const since = opts.since ? BigInt(opts.since.getTime()) * TICKS_PER_MS + TICKS_TO_1970 : 0n;
  const rows = await queryNotifications(
    home,
    `select n.Id as id, lower(h.PrimaryId) as app, n.Payload as xml,
            (n.ArrivalTime - ${TICKS_TO_1970}) / ${TICKS_PER_MS} as ms
     from Notification n join NotificationHandler h on h.RecordId = n.HandlerId
     where ${rowsWhere('n.Id', opts)} and n.Type = 'toast'
       and coalesce(n.ArrivalTime, 0) >= ${since} and lower(h.PrimaryId) in (${ids})
     order by n.Id limit ${Math.floor(opts.limit ?? 1000)}`
  );
  if (!Array.isArray(rows)) return rows;
  const appBy = Object.fromEntries(
    Object.entries(WINDOWS_ALERT_APPS).map(([k, v]) => [k.toLowerCase(), v])
  );
  const out: Msg[] = [];
  let last = opts.after ?? 0;
  for (const r of rows) {
    last = Math.max(last, Number(r.id));
    const [title = '', ...body] = toastLines(String(r.xml ?? ''));
    const app = appBy[String(r.app)] ?? 'an app';
    const at = new Date(Number(r.ms));
    const msg = alertMessage({ id: r.id, app, at, title, subtitle: '', body: body.join(' ') });
    if (msg) out.push(msg);
  }
  return { ok: true, last, ...holdLater(out, opts.until) };
}

/**
 * The newest notification's id in Windows' store now, so the watcher reads only what comes
 * after (on a resume, the gap is never read). Ids only grow: the store keeps its counter in
 * `Metadata` (`CurrentNotificationId`), so a dismissed toast's id is not given again. 0 when the
 * store cannot be read, as the Mac's cursor is.
 */
export async function windowsAlertCursor(home: string): Promise<number> {
  if (!available('alerts')) return 0;
  const rows = await queryNotifications(home, 'select max(Id) as id from Notification');
  return Array.isArray(rows) ? Number(rows[0]?.id) || 0 : 0;
}
