// The mail source: the one place the core reads Apple Mail, only with "Mail" on
// (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md). Each mail is logged as a message
// (`kind: 'message'`, id `mail:<row>`, `app: 'Mail'`), so the processors that read messages read it
// too: passages, the day, the list and, with the study on, the user's own sent mail. Like messages,
// its text leaves the log once read, and a read from a time puts it back.
//
// With "Read attachments" on as well (`DeepChoice.mailAttachments`), the text of each PDF or Office
// file a mail holds is logged as its own event (`kind: 'attachment'`, id `mail:<row>:<n>`), so the
// door judges it apart from the mail and a rule it hits holds that file alone. It is never a
// message: no list, day or people reader sees it. `processors/attachments.ts` keeps it as passages.
import {
  DAY_MS,
  type JsonValue,
  type MissedWhy,
  type ReadContext,
  type UuliEvent
} from '@uuli/contract';
import {
  loadContacts,
  looksLikeOneTimeCode,
  looksSecret,
  newestMailRow,
  readMail,
  type HeldRow,
  type ReadOptions
} from '@uuli/funnel';
import { messageEvent } from './messages.ts';

/** A mail as the reader gives it, with its attachments' text when "Read attachments" is on. */
type MailMsg = Extract<Awaited<ReturnType<typeof readMail>>, { ok: true }>['messages'][number];

/** The kind of an attachment's event. Only the attachments processor listens for it. */
export const ATTACHMENT_KIND = 'attachment';

const ID = 'mail';

/** A first read reaches this far back. */
const FIRST_DAYS = 90;
/** At most this many rows after the cursor in one read, and in a first or look-back read. */
const LIMITS = { after: 1000, back: 5000 };
/** At most this many held rows, or the cursor would grow without bound. */
const MAX_HELD = 50;

/** Where Mail was read to: its last index row, plus rows at or below it dated later, held. */
interface Cursor {
  last?: number;
  held: HeldRow[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';

function parseCursor(saved: string | undefined): Cursor {
  const cursor: Cursor = { held: [] };
  if (saved === undefined) return cursor;
  let v: unknown;
  try {
    v = JSON.parse(saved);
  } catch {
    return cursor;
  }
  if (!isRecord(v)) return cursor;
  if (typeof v.last === 'number' && Number.isInteger(v.last)) cursor.last = v.last;
  if (Array.isArray(v.held))
    cursor.held = v.held.filter(
      (h): h is HeldRow =>
        isRecord(h) &&
        typeof h.row === 'number' &&
        typeof h.at === 'string' &&
        !Number.isNaN(Date.parse(h.at))
    );
  return cursor;
}

const saveCursor = (c: Cursor): string =>
  JSON.stringify({ ...(c.last !== undefined ? { last: c.last } : {}), held: c.held });

/**
 * A mail event's index row, or null for any other event. An attachment's event has none here: a
 * read that leaves its file out (the switch off, or past the read's cap) never takes it back.
 */
function rowOf(event: UuliEvent): number | null {
  const m = /^mail:(\d+)$/.exec(event.id);
  return m ? Number(m[1]) : null;
}

/** The index row of a mail or of one of its attachments, or null for any other event. */
function mailRowOf(event: UuliEvent): number | null {
  const m = /^mail:(\d+)(?::\d+)?$/.exec(event.id);
  return m ? Number(m[1]) : null;
}

/** Whether "Mail" is on: the deep switch. */
const mailOn = (ctx: ReadContext) => ctx.switches.mail === true;
/** Whether "Read attachments" is on too. Without Mail it reads nothing. */
const attachmentsOn = (ctx: ReadContext) => mailOn(ctx) && ctx.switches.mailAttachments === true;

/**
 * One attachment's text as its own event, beside its mail: who sent the mail (or who it went to),
 * its subject and the file's name, so the door and the passage judge them with the text.
 */
export function attachmentEvent(
  m: MailMsg,
  n: number,
  file: { name: string; text: string },
  seen: string
): UuliEvent {
  const body: { [key: string]: JsonValue } = {
    name: file.name,
    text: file.text,
    mail: m.id,
    conversation: m.conversation,
    fromMe: m.fromMe
  };
  if (m.conversationName !== undefined) body.conversationName = m.conversationName;
  if (m.sender !== undefined) body.sender = m.sender;
  if (m.subject !== undefined) body.subject = m.subject;
  return {
    id: `${m.id}:${n}` as UuliEvent['id'],
    at: m.at,
    seen,
    source: ID,
    kind: ATTACHMENT_KIND,
    handles: [m.conversation],
    body
  };
}

/**
 * The rows after the cursor and its held rows now due; with `from`, also rows dated `from` on.
 * Rows dated after `ctx.now` are held, not logged. The cursor never moves back. An unreadable
 * index (Full Disk Access refused) is named as missed.
 */
async function* read(
  ctx: ReadContext,
  since: string | undefined,
  from: Date | undefined,
  covered?: (covers: (event: UuliEvent) => boolean) => void
): AsyncIterable<UuliEvent> {
  if (!mailOn(ctx)) return;
  const cursor = parseCursor(since);
  const next: Cursor = { last: cursor.last, held: [] };
  const now = ctx.now.toISOString();
  const contacts = await loadContacts(ctx.home);
  const start = new Date(ctx.now.getTime() - FIRST_DAYS * DAY_MS);
  const back = cursor.last === undefined ? (from && from < start ? from : start) : from;
  const due = cursor.held.filter((h) => h.at <= now);
  const reads: ReadOptions[] = [
    cursor.last === undefined ? null : { after: cursor.last, limit: LIMITS.after, until: ctx.now },
    back ? { since: back, limit: LIMITS.back, until: ctx.now } : null,
    due.length ? { rows: due.map((h) => h.row), until: ctx.now } : null
  ].filter((o) => o !== null);
  const found = new Map<string, MailMsg>();
  const attachments = attachmentsOn(ctx);
  const stillHeld = cursor.held.filter((h) => h.at > now);
  let lookedBack: number | undefined;
  const failed = new Set<MissedWhy>();
  for (const o of reads) {
    const r = await readMail(ctx.home, { ...o, ...(attachments ? { attachments } : {}) }, contacts);
    // No Mail on this Mac: nothing is left unread.
    if (!r.ok && r.reason === 'missing') continue;
    if (!r.ok) {
      if (o.rows) stillHeld.push(...due);
      failed.add(r.reason === 'denied' ? 'denied' : 'unreadable');
      continue;
    }
    for (const m of r.messages) found.set(m.id, m);
    stillHeld.push(...r.held);
    if (o.rows) continue;
    next.last = Math.max(next.last ?? 0, r.last);
    if (o.since) lookedBack = r.last;
  }
  for (const why of failed) ctx.missed('Mail', why);
  const byRow = new Map(stillHeld.map((h) => [h.row, h]));
  const held = [...byRow.values()].sort((a, b) => a.at.localeCompare(b.at) || a.row - b.row);
  if (held.length > MAX_HELD) ctx.missed('Mail', 'cap');
  next.held = held.slice(0, MAX_HELD);
  // A read that reached nothing keeps no cursor, so the first real read still looks back.
  if (next.last !== undefined) ctx.cursor(saveCursor(next));
  covered?.((event) => {
    const row = rowOf(event);
    return row !== null && lookedBack !== undefined && row <= lookedBack;
  });
  const seen = ctx.now.toISOString();
  for (const m of [...found.values()].sort((a, b) => a.at.localeCompare(b.at))) {
    yield messageEvent(m, seen);
    if (!attachments) continue;
    for (const [n, file] of (m.attached ?? []).entries()) {
      // The door checks for codes only in messages; a file of them is never logged either.
      if (looksSecret(file.text) || looksLikeOneTimeCode(file.text)) continue;
      yield attachmentEvent(m, n, file, seen);
    }
  }
}

// A `RereadSource` and `JumpableSource`, checked where `readSource` and `jumpSource` take it.
export const mailSource = {
  id: ID,
  reads: 'Apple Mail as it arrives, Junk and Trash left out, with your yes',
  runs: { everyMinutes: 2 },
  read: (ctx: ReadContext, since?: string) => read(ctx, since, undefined),
  readFrom: (
    ctx: ReadContext,
    since: string | undefined,
    from: Date,
    covered: (covers: (event: UuliEvent) => boolean) => void
  ) => read(ctx, since, from, covered),
  /**
   * A held row is not passed: the read that held it has not logged it. An attachment is passed
   * with its mail, so a read from a time never adds the files of a mail read before.
   */
  passed(saved: string, event: UuliEvent): boolean {
    const row = mailRowOf(event);
    if (row === null) return false;
    const c = parseCursor(saved);
    return c.last !== undefined && row <= c.last && !c.held.some((h) => h.row === row);
  },
  /**
   * The cursor moved to Mail's newest row; a held row still in the future stays. With "Mail" off
   * nothing is opened (hard rule 2); turning it back on jumps first, so the time it was off is
   * never read.
   */
  async cursorNow(ctx: ReadContext, since: string): Promise<string> {
    if (!mailOn(ctx)) return since;
    const c = parseCursor(since);
    const newest = await newestMailRow(ctx.home);
    const now = ctx.now.toISOString();
    return saveCursor({
      last: newest === null ? c.last : Math.max(c.last ?? 0, newest),
      held: c.held.filter((h) => h.at > now)
    });
  }
};
