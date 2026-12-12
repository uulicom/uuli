// Apple Mail, read-only, only with "Mail" on (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md).
// Headers come from Mail's own index (`~/Library/Mail/V*/MailData/Envelope Index`, SQLite, opened
// read-only with its WAL), the text from each mail's `.emlx` file beside its mailbox. Junk, Trash
// and Drafts are never read. Mail's folder needs Full Disk Access, like Messages: refused, the read
// says 'denied'. Text is returned to the caller, which guards it; nothing here stores or sends.
// An attachment is named only, unless the caller passes `attachments` ("Read attachments" on):
// then the text of a PDF or Office file inside the mail's own file is read too (`attachments.ts`).
//
// The reader takes the home folder, so the environment creator can point it at an invented
// person's home instead of the real one.
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { available, queryRows } from '@uuli/platform';
import { breathe } from '../util/breathe.ts';
import { exists, isDenied } from '../util/fs.ts';
import type { Row } from '../util/sqlite.ts';
import {
  handleKey,
  type Contact,
  type HeldRow,
  type Msg,
  type ReadOptions,
  type ReadResult
} from '../messages/read.ts';
import { attachmentText } from './attachments.ts';
import {
  ATTACHED_MAIL_MAX_BYTES,
  attachmentFormat,
  decodeWords,
  emlxMessage,
  isBulk,
  MAIL_MAX_BYTES,
  mailFiles,
  parseHeaders,
  parseMail
} from './mime.ts';

/** Mail's folder under the home. Its newest `V<n>` folder holds the index and the mailboxes. */
export const MAIL_DIR = 'Library/Mail';
/** The index inside a `V<n>` folder. */
export const ENVELOPE_INDEX = 'MailData/Envelope Index';

/** The longest text kept from one mail, in characters. */
export const MAIL_TEXT_MAX = 8_000;
/** Mails whose files are read at once. */
const FILES_AT_ONCE = 8;
/** With "Read attachments" on: the newest mails in one read whose attachments are read. */
export const ATTACHED_MAILS_PER_READ = 25;
/** With "Read attachments" on: the most attachments read from one mail. */
export const ATTACHMENTS_PER_MAIL = 5;

/** One attachment's text, read with "Read attachments" on. */
export interface AttachedText {
  name: string;
  text: string;
}

/** A mail as `readMail` gives it: a message, with its attachments' text when they were read. */
export type MailMsg = Msg & { attached?: AttachedText[] };

/** What `readMail` gives: the messages readers' result, each message a mail. */
export type MailRead =
  | (Omit<Extract<ReadResult, { ok: true }>, 'messages'> & { ok: true; messages: MailMsg[] })
  | Extract<ReadResult, { ok: false }>;

/** A mailbox never read: junk, deleted mail and unsent drafts, by its last name in any account. */
const NEVER_BOXES =
  /^(junk|junk e-?mail|spam|bulk mail|trash|deleted items|deleted messages|bin|drafts|outbox)$/i;
/** A mailbox of mail the user sent. */
const SENT_BOXES = /^(sent|sent items|sent messages|sent mail)$/i;

/** A mailbox's address in Mail's index: `imap://<account>/INBOX`, `local:///Archive`. */
interface Box {
  account: string;
  path: string[];
}

export function boxOf(url: string): Box | null {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/]*)\/?(.*)$/i.exec(url.trim());
  if (!m) return null;
  const path = m[2]
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  return { account: m[1], path };
}

const lastName = (box: Box | null) => box?.path.at(-1) ?? '';

/** Whether a mailbox is never read (Junk, Trash, Drafts) by its address. */
export const neverRead = (url: string): boolean => NEVER_BOXES.test(lastName(boxOf(url)));
/** Whether a mailbox holds the user's sent mail. */
export const isSent = (url: string): boolean => SENT_BOXES.test(lastName(boxOf(url)));

/** The newest `V<n>` folder with an index, or a reason it cannot be read. */
export async function mailRoot(
  home: string
): Promise<{ ok: true; root: string } | { ok: false; reason: 'missing' | 'denied' | 'other' }> {
  const dir = join(home, MAIL_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    return { ok: false, reason: isDenied(e) ? 'denied' : 'missing' };
  }
  const versions = names
    .filter((n) => /^V\d+$/.test(n))
    .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  for (const v of versions) {
    const root = join(dir, v);
    try {
      await stat(join(root, ENVELOPE_INDEX));
      return { ok: true, root };
    } catch (e) {
      if (isDenied(e)) return { ok: false, reason: 'denied' };
    }
  }
  return { ok: false, reason: 'missing' };
}

/** Where an index row's `.emlx` lives: `Data/<thousands, digits reversed>/Messages/<row>.emlx`. */
export function emlxTail(row: number): string[] {
  const k = Math.floor(row / 1000);
  const digits = k > 0 ? String(k).split('').reverse() : [];
  return ['Data', ...digits, 'Messages'];
}

/** Finds each mail's file under its mailbox folder, caching each folder's store folders. */
class Files {
  private stores = new Map<string, Promise<string[]>>();
  private root: string;
  constructor(root: string) {
    this.root = root;
  }

  /** The mailbox folder, then each folder inside it that holds a `Data` folder. */
  private storesOf(mbox: string): Promise<string[]> {
    let found = this.stores.get(mbox);
    if (!found) {
      found = (async () => {
        const out = [mbox];
        try {
          for (const e of await readdir(mbox, { withFileTypes: true }))
            if (
              e.isDirectory() &&
              !e.name.endsWith('.mbox') &&
              (await exists(join(mbox, e.name, 'Data')))
            )
              out.push(join(mbox, e.name));
        } catch {
          // A mailbox folder that cannot be listed has no files to find.
        }
        return out;
      })();
      this.stores.set(mbox, found);
    }
    return found;
  }

  async find(url: string, row: number): Promise<string | null> {
    const box = boxOf(url);
    if (!box) return null;
    const account = box.account && box.account !== 'localhost' ? box.account : 'Mailboxes';
    const mbox = join(this.root, account, ...box.path.map((p) => `${p}.mbox`));
    for (const store of await this.storesOf(mbox))
      for (const name of [`${row}.emlx`, `${row}.partial.emlx`]) {
        const file = join(store, ...emlxTail(row), name);
        if (await exists(file)) return file;
      }
    return null;
  }
}

/** One mail's text, attachments and bulk mark from its file, or null when it cannot be read. */
async function readBody(
  file: string
): Promise<{ text: string; attachments: string[]; bulk: boolean } | null> {
  try {
    const s = await stat(file);
    if (!s.isFile()) return null;
    const bytes = await readFile(file);
    const parsed = parseMail(emlxMessage(bytes.subarray(0, MAIL_MAX_BYTES + 32)));
    return { text: parsed.text, attachments: parsed.attachments, bulk: parsed.bulk };
  } catch {
    return null;
  }
}

/** The most bytes read for a mail's headers alone. */
const HEAD_BYTES = 16_384;

/** Whether a mail came from a list, from its headers alone: its text is never read. */
async function readHead(
  file: string
): Promise<{ text: string; attachments: string[]; bulk: boolean } | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0);
    const message = emlxMessage(buf.subarray(0, bytesRead)).toString('latin1');
    const end = message.search(/\r?\n\r?\n/);
    return {
      text: '',
      attachments: [],
      bulk: isBulk(parseHeaders(end < 0 ? message : message.slice(0, end)))
    };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** Runs `job` over `items`, `n` at a time, in order. */
async function inBatches<T, R>(items: T[], n: number, job: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += n)
    out.push(...(await Promise.all(items.slice(i, i + n).map(job))));
  return out;
}

const tidy = (s: string) =>
  s
    .replace(/[￼�​]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();

/** Which rows a query reads: `rows` when given, else those after `after`. */
function rowsWhere(opts: ReadOptions): string {
  if (opts.rows) return `m.ROWID in (${opts.rows.map((r) => Math.floor(r)).join(',') || '0'})`;
  return `m.ROWID > ${Math.floor(opts.after ?? 0)}`;
}

/** Index rows as a query gave them: a failure is 'denied' or null. */
async function query(path: string, sql: string): Promise<Row[] | 'denied' | null> {
  const r = await queryRows(path, sql, { timeoutMs: 60_000 });
  if (!r.ok)
    return /authori[sz]ation denied|unable to open|operation not permitted/i.test(r.error)
      ? 'denied'
      : null;
  return r.rows;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Mail from Apple Mail's index and files, oldest row first, as messages with `app: 'Mail'` and ids
 * `mail:<row>`. Junk, Trash and Drafts, and mail marked deleted, are counted in `last` but never
 * read. A received mail's conversation is its sender's address; a sent one's, its first recipient's.
 * Bulk mail (a list or an automated sender) carries `bulk` and no `sender`, so it names no person.
 */
export async function readMail(
  home: string,
  opts: ReadOptions & { headersOnly?: boolean; attachments?: boolean } = {},
  contacts?: Map<string, Contact>
): Promise<MailRead> {
  if (!available('mail')) return { ok: false, reason: 'missing' };
  const found = await mailRoot(home);
  if (!found.ok) return found;
  const db = join(found.root, ENVELOPE_INDEX);
  const boxes = await query(db, 'select ROWID as id, url from mailboxes');
  if (boxes === 'denied') return { ok: false, reason: 'denied' };
  if (!boxes) return { ok: false, reason: 'other' };
  const urlOf = new Map(boxes.map((b) => [Number(b.id), str(b.url)]));
  const sentIds = boxes.filter((b) => isSent(str(b.url))).map((b) => Math.floor(Number(b.id)));
  const ownRows = sentIds.length
    ? await query(
        db,
        `select distinct lower(a.address) as addr from messages m join addresses a on a.ROWID = m.sender
         where m.mailbox in (${sentIds.join(',')})`
      )
    : [];
  // The user's own addresses: whoever sent the mail in a Sent mailbox.
  const mine = new Set(
    Array.isArray(ownRows) ? ownRows.map((r) => str(r.addr)).filter(Boolean) : []
  );
  const since = opts.since ? Math.floor(opts.since.getTime() / 1000) : 0;
  const rows = await query(
    db,
    `select m.ROWID as id, coalesce(m.date_received, m.date_sent) as d, m.mailbox as box,
            m.deleted as del, a.address as addr, a.comment as name, s.subject as subj
     from messages m
     left join addresses a on a.ROWID = m.sender
     left join subjects s on s.ROWID = m.subject
     where ${rowsWhere(opts)} and coalesce(m.date_received, m.date_sent, 0) >= ${since}
     order by m.ROWID limit ${Math.floor(opts.limit ?? 5000)}`
  );
  if (rows === 'denied') return { ok: false, reason: 'denied' };
  if (!rows) return { ok: false, reason: 'other' };
  let last = opts.after ?? 0;
  const wanted: { r: Row; url: string; sent: boolean }[] = [];
  for (const r of rows) {
    last = Math.max(last, Number(r.id));
    const url = urlOf.get(Number(r.box)) ?? '';
    if (!url || neverRead(url) || Number(r.del) === 1) continue;
    const sent = isSent(url) || mine.has(str(r.addr).toLowerCase());
    wanted.push({ r, url, sent });
  }
  // Who each sent mail went to: its first "To" recipient, else its first of any kind.
  const sentRows = wanted.filter((w) => w.sent).map((w) => Math.floor(Number(w.r.id)));
  const to = new Map<number, { addr: string; name: string }>();
  if (sentRows.length) {
    const recips = await query(
      db,
      `select r.message as id, a.address as addr, a.comment as name from recipients r
       join addresses a on a.ROWID = r.address
       where r.message in (${sentRows.join(',')}) order by r.message, r.type, r.position`
    );
    if (Array.isArray(recips))
      for (const x of recips)
        if (!to.has(Number(x.id))) to.set(Number(x.id), { addr: str(x.addr), name: str(x.name) });
  }
  const reached = await howAddressed(
    db,
    wanted.filter((w) => !w.sent).map((w) => Math.floor(Number(w.r.id))),
    mine
  );
  const files = new Files(found.root);
  // With "Read attachments" on: each read mail's file, for its attachments after.
  const fileOf = new Map<string, string>();
  const out = await inBatches(wanted, FILES_AT_ONCE, async ({ r, url, sent }) => {
    const row = Math.floor(Number(r.id));
    const file = await files.find(url, row);
    if (file) fileOf.set(`mail:${row}`, file);
    // Headers only: the scan's counts need only whether a mail came from a list, never its text.
    const body = !file ? null : opts.headersOnly ? await readHead(file) : await readBody(file);
    const subject = tidy(decodeWords(str(r.subj)));
    const text = tidy(body?.text ?? '').slice(0, MAIL_TEXT_MAX) || subject;
    if (!text) return null;
    const other = sent ? to.get(row) : { addr: str(r.addr), name: str(r.name) };
    const addr = (other?.addr ?? '').trim().toLowerCase();
    const inContacts = contacts?.get(handleKey(addr))?.name;
    const shown = inContacts ?? (decodeWords(other?.name ?? '') || undefined);
    const bulk = !sent && (body?.bulk ?? false);
    const how = sent ? undefined : reached.get(row);
    const m: Msg = {
      app: 'Mail',
      id: `mail:${row}`,
      at: new Date(Number(r.d) * 1000).toISOString(),
      fromMe: sent,
      conversation: addr || 'unknown',
      conversationName: shown ?? (addr || undefined),
      group: how?.group ?? false,
      ...(how ? { addressed: how.addressed } : {}),
      ...(!sent && inContacts ? { contact: true } : {}),
      sender: sent || bulk ? undefined : (shown ?? (addr || undefined)),
      text,
      ...(subject ? { subject } : {}),
      ...(bulk ? { bulk: true } : {}),
      ...(body?.attachments.length ? { attachments: body.attachments } : {})
    };
    return m;
  });
  const messages: MailMsg[] = out.filter((m): m is Msg => m !== null);
  if (opts.attachments && !opts.headersOnly) await readAttachments(messages, fileOf);
  return { ok: true, last, ...holdLater(messages, opts.until) };
}

/**
 * The text of the attachments Uuli reads (PDFs and Office files, by name and then by their bytes),
 * for the newest `ATTACHED_MAILS_PER_READ` mails that name one, at most `ATTACHMENTS_PER_MAIL` each.
 * Each comes from the mail's own file, never Mail's attachment folder. One the mail does not hold
 * whole (Mail keeps a large one apart) is left named only.
 */
async function readAttachments(messages: MailMsg[], fileOf: Map<string, string>): Promise<void> {
  const named = messages.filter((m) => m.attachments?.some((a) => attachmentFormat(a) !== null));
  for (const m of named.slice(-ATTACHED_MAILS_PER_READ)) {
    const file = fileOf.get(m.id);
    if (!file) continue;
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch {
      continue;
    }
    const attached: AttachedText[] = [];
    for (const f of mailFiles(emlxMessage(bytes, ATTACHED_MAIL_MAX_BYTES)).slice(
      0,
      ATTACHMENTS_PER_MAIL
    )) {
      await breathe();
      const text = await attachmentText(f);
      if (text) attached.push({ name: f.name, text });
    }
    if (attached.length) m.attached = attached;
  }
}

/** Mail's recipient kinds in its index. */
const TO = 0;
const CC = 1;

/**
 * How each received mail reached the user, from its recipients in the index: on the To line, only
 * copied, or on neither (a Bcc or a list address), and whether it went to anyone else too. The
 * user's own addresses are those they sent from; with none known, a mail with one To and no Cc is
 * theirs alone, and one with more went to a group, read as on its To line.
 */
async function howAddressed(
  db: string,
  rows: number[],
  mine: Set<string>
): Promise<Map<number, { addressed: 'to' | 'cc' | 'none'; group: boolean }>> {
  const out = new Map<number, { addressed: 'to' | 'cc' | 'none'; group: boolean }>();
  if (!rows.length) return out;
  const recips = await query(
    db,
    `select r.message as id, r.type as type, lower(a.address) as addr from recipients r
     join addresses a on a.ROWID = r.address where r.message in (${rows.join(',')})`
  );
  if (!Array.isArray(recips)) return out;
  const by = new Map<number, { type: number; addr: string }[]>();
  for (const x of recips) {
    const id = Number(x.id);
    by.set(id, [...(by.get(id) ?? []), { type: Number(x.type), addr: str(x.addr) }]);
  }
  for (const [id, list] of by) {
    const shown = list.filter((x) => x.type === TO || x.type === CC);
    const own = (type: number) => list.some((x) => x.type === type && mine.has(x.addr));
    const addressed: 'to' | 'cc' | 'none' = mine.size
      ? own(TO)
        ? 'to'
        : own(CC)
          ? 'cc'
          : 'none'
      : list.some((x) => x.type === TO)
        ? 'to'
        : 'none';
    const others = shown.filter((x) => !mine.has(x.addr)).length;
    out.set(id, { addressed, group: mine.size ? others > 0 : shown.length > 1 });
  }
  return out;
}

/** The mail at or before `until`, and the rest as held rows, as the messages readers do. */
function holdLater(
  messages: MailMsg[],
  until: Date | undefined
): { messages: MailMsg[]; held: HeldRow[] } {
  if (!until) return { messages, held: [] };
  const end = until.toISOString();
  const held = messages
    .filter((m) => m.at > end)
    .map((m) => ({ row: Number(m.id.slice('mail:'.length)), at: m.at }))
    .sort((a, b) => a.at.localeCompare(b.at));
  return { messages: messages.filter((m) => m.at <= end), held };
}

/** The newest row in Mail's index now, or null when it cannot be read. */
export async function newestMailRow(home: string): Promise<number | null> {
  if (!available('mail')) return null;
  const found = await mailRoot(home);
  if (!found.ok) return null;
  const rows = await query(
    join(found.root, ENVELOPE_INDEX),
    'select max(ROWID) as n from messages'
  );
  return Array.isArray(rows) ? Number(rows[0]?.n) || 0 : null;
}
