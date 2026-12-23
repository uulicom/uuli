// A chat's tools over what Uuli reads with its own switches: the calendar for a range, messages by
// words, person and time, and what Uuli keeps (search and one whole text). Each reads the truth
// layer or the passages as they stand, through the tool's own gate.
import { stat } from 'node:fs/promises';
import { check, titlesOnlyAt } from './scope.ts';
import { type AccessChoice, DAY_MS, dueStart } from '@uuli/contract';
import { memory, type PassageRow } from '@uuli/memory';
import { EXITS, FULL_TEXT_NOTICE, isPassage, type Gate } from '../gate/index.ts';
import { filesOfDocs } from '../kept-search.ts';
import type { PassagePart } from '../gate/types.ts';
import { passagePart } from '../passages/part.ts';
import { MESSAGE_MAX } from '../processors/passages.ts';
import { readText } from '../passages/read.ts';
import { searchContext } from '../recall/search.ts';
import { asCite, cite } from '../recall/prompt.ts';
import { sheetLines, type SheetLine } from '../recall/sheet-lines.ts';
import { calendarSource } from '../sources/calendar.ts';
import { lastWindowRead } from '../sources/read.ts';
import { factSheet } from '../truth/sheet.ts';
import { recallSettings } from './recall-settings.ts';
import { said, type LiveLine, type LiveRead } from './lines.ts';

/** The longest range one calendar read covers. */
export const CALENDAR_DAYS = 62;
export const EVENTS_MAX = 100;
export const MESSAGES_MAX = 20;
const MESSAGE_CHARS = 600;
/** A mail says more than a message: its due date or price may sit far down. */
const MAIL_CHARS = 2_000;

/** A date or date and time the AI wrote, or null. A bare date is that day's start, local time. */
function dateOf(s: string | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The end of a range: a bare date reaches the end of that day. */
function endOf(s: string | undefined): Date | null {
  const d = dateOf(s);
  if (!d) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s!.trim()) ? new Date(d.getTime() + DAY_MS) : d;
}

/**
 * What is on between `from` and `to`: the fact sheet for that range (`truth/sheet.ts`), as the
 * same lines a chat's Coming up says (`recall/sheet-lines.ts`): two timed things that overlap,
 * each list item due then with where it sits, and each occurrence (a time the user told Uuli wins
 * over the calendar's). What the rules hold keeps its place as a stand-in with its kind and time,
 * made in the chat's map (`gate/stand-ins.ts`), so a day is never called empty.
 */
export async function readCalendarRange(
  fromS: string,
  toS: string | undefined,
  gate: Gate,
  now: Date,
  /** With the calendar tools on: each event's id, which they change it by. */
  withIds = false
): Promise<LiveRead> {
  const from = dateOf(fromS);
  const to = endOf(toS ?? fromS);
  if (!from || !to || to <= from)
    return said('Give the range as dates, such as from 2026-12-08 to 2026-12-14.');
  if (to.getTime() - from.getTime() > CALENDAR_DAYS * DAY_MS)
    return said(`Uuli reads at most ${CALENDAR_DAYS} days at a time: ask for a shorter range.`);
  const sheet = await factSheet(now, { from, to });
  const read = await sheetLines(sheet, gate, { now, theirWords: true, events: EVENTS_MAX });
  const lines: LiveLine[] = [];
  const at = new Map(sheet.items.map((i) => [i.ref, dueStart(i.state.due!).toISOString()]));
  const live = (l: SheetLine, kind: 'list' | 'calendar'): LiveLine => {
    const ref = l.refs?.[0];
    const when = l.at ?? (ref ? at.get(ref as `item:${string}`) : undefined);
    // A held line leaves as its stand-in: its kind and time, never its words.
    if (l.heldAs) return { cite: asCite(`${kind}:held@${when ?? ''}`), text: l.heldAs, at: when };
    const id =
      withIds && kind === 'calendar' && ref?.startsWith('event:')
        ? ` (id ${ref.slice('event:'.length)})`
        : '';
    const { heldAs: _h, ...rest } = l;
    return {
      ...rest,
      cite: asCite(
        ref?.startsWith('item:')
          ? cite('list', ref.slice('item:'.length))
          : ref
            ? cite('calendar', ref)
            : l.cite.replace(/^ahead:/, 'calendar:')
      ),
      text: `${l.text}${id}`,
      whole: `${l.whole}${id}`,
      ...(when ? { at: when } : {})
    };
  };
  for (const l of [...read.firm, ...read.loose]) lines.push(live(l, 'list'));
  for (const l of read.calendar) lines.push(live(l, 'calendar'));
  lines.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  // Clashes first, as Coming up says them, so the answer raises them unasked.
  lines.unshift(...read.clashes.map((l) => live(l, 'calendar')));
  const last = await lastWindowRead(calendarSource);
  const notes = [
    ...(last
      ? [`Uuli last read the calendar at ${last.at.slice(11, 16)} UTC on ${last.at.slice(0, 10)}.`]
      : []),
    ...(!sheet.complete && sheet.readTo
      ? [
          `The calendar read reaches only to ${sheet.readTo.slice(0, 10)}: say nothing about after it.`
        ]
      : []),
    ...(!lines.length ? ['Nothing is on the calendar or the list in that range.'] : [])
  ];
  return { heading: 'Their calendar, read just now', lines, notes };
}

/**
 * Messages and chat alerts Uuli keeps, nearest first by words, narrowed by who and when. With no
 * words, the newest from that person or in that range.
 */
export async function searchMessages(
  q: {
    words?: string;
    person?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  },
  gate: Gate,
  source: 'messages' | 'mail' = 'messages'
): Promise<LiveRead> {
  const words = (q.words ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const person = q.person?.trim() || null;
  const from = dateOf(q.from);
  const to = endOf(q.to);
  const mail = source === 'mail';
  if (!words.length && !person && !from)
    return said(`Give some words, a person or a date to search ${mail ? 'mail' : 'messages'} by.`);
  const limit = Math.min(MESSAGES_MAX, Math.max(1, Math.floor(q.limit ?? MESSAGES_MAX)));
  const mem = await memory();
  const offset = q.offset ?? 0;
  const tsq = words.map((w) => `${w.replace(/'/g, '')}:*`).join(' | ');
  // A mail's attachments are named on its logged event, which keeps them after its text goes.
  const r = await mem.db.query<PassageRow & { attached: number }>(
    `select p.id, p.source, p.kind, p.item, p.title, p.text, p.at, p.from_me, p.who,
            p.conversation, p.app,
            coalesce(jsonb_array_length(case when jsonb_typeof(e.body->'attachments') = 'array'
              then e.body->'attachments' end), 0) as attached
     from passages p left join events e on e.id = p.item
     where p.kind in ('message', 'alert') and p.source = $6
       and ($1::text = '' or p.tsv @@ to_tsquery('english', $1))
       and ($2::text is null or p.who ilike '%' || $2 || '%' or p.title ilike '%' || $2 || '%'
            or p.conversation ilike '%' || $2 || '%')
       and ($3::timestamptz is null or p.at >= $3)
       and ($4::timestamptz is null or p.at < $4)
     order by ${tsq ? `ts_rank(p.tsv, to_tsquery('english', $1), 1) desc,` : ''} p.at desc nulls last, p.id
     limit $5 offset $7`,
    [tsq, person, from, to, limit + 1, source, offset]
  );
  if (!r.rows.length)
    return said(
      `No ${mail ? 'mail' : 'messages'} matched these filters. If you have a clue from the conversation, try its subject words without the name or date filter.`
    );
  const lines: LiveLine[] = r.rows.slice(0, limit).map(({ attached, ...row }) => {
    const part = passagePart(row, mail ? MAIL_CHARS : MESSAGE_CHARS);
    return {
      cite: `passage:${row.id}`,
      text: '',
      label: mail ? 'Your mail, searched just now' : 'Your messages, searched just now',
      passage: mail ? { ...part, head: `${part.head} · ${mailHeld(row.text, attached)}` } : part,
      ...(row.at ? { at: row.at.toISOString() } : {})
    };
  });
  const heading = mail ? 'Mail, searched just now' : 'Messages, searched just now';
  const notes =
    r.rows.length > limit
      ? [`More matches. Repeat with the same filters and offset ${offset + limit}.`]
      : [];
  return { heading, lines, notes };
}

const count = (n: number) => n.toLocaleString('en-GB');

/**
 * How much of one mail Uuli holds and sends, from what it kept, so the AI never implies there is
 * more: "Uuli holds the whole mail, 3,412 characters; the first 2,000 here", "Uuli holds its first
 * 4,000 characters only", and "2 attachments, named only, not read".
 */
export function mailHeld(text: string, attached: number): string {
  const n = text.length;
  const held =
    n >= MESSAGE_MAX
      ? `Uuli holds its first ${count(MESSAGE_MAX)} characters only`
      : `Uuli holds the whole mail, ${count(n)} characters`;
  const here = n > MAIL_CHARS ? `; the first ${count(MAIL_CHARS)} here` : '';
  const files = attached
    ? `; ${attached} ${attached === 1 ? 'attachment' : 'attachments'}, named only, not read`
    : '';
  return `${held}${here}${files}`;
}

/**
 * Mail Uuli keeps (Apple Mail, with "Mail" on), nearest first by words, narrowed by who sent it
 * (a name or an address) and since a date. Each mail's subject is in its title, so it is searched
 * too. docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md
 */
export function searchMail(
  q: { words?: string; from?: string; since?: string; limit?: number; offset?: number },
  gate: Gate
): Promise<LiveRead> {
  return searchMessages(
    { words: q.words, person: q.from, from: q.since, limit: q.limit, offset: q.offset },
    gate,
    'mail'
  );
}

export { FOUND_NODES, FOUND_PASSAGES } from '../kept-search.ts';
export async function searchMemory(
  query: string,
  gate: Gate,
  now: Date,
  opts: {
    offset?: number;
    vector?: (q: string) => Promise<number[]>;
    fileAccess?: AccessChoice | null;
    signal?: AbortSignal;
  } = {}
): Promise<LiveRead> {
  if (!gate.fullText) return said(FULL_TEXT_NOTICE);
  const { items, notes, documents } = await searchContext(query, gate, now, opts);
  notes.push(...recallSettings(await (await memory()).getSetting<AccessChoice>('access')));
  opts.signal?.throwIfAborted();
  const lines: LiveLine[] = items.map(({ n: _number, searchScore: _rank, ...e }) => ({
    ...e,
    cite: asCite(e.cite)
  }));
  if (!lines.length)
    return { heading: '', lines, notes: ['No matching evidence found.', ...notes] };
  const files =
    opts.fileAccess !== undefined
      ? await filesOfDocs(await memory(), documents)
      : new Map<string, { key: string }>();
  for (const p of documents) {
    opts.signal?.throwIfAborted();
    const line = lines.find((l) => l.cite === `passage:${p.id}`);
    if (!line?.passage) continue;
    const path = files.get(p.item)?.key;
    const source = path ? check(path, opts.fileAccess ?? null) : null;
    const part = { ...line.passage };
    line.passage = part;
    part.head = `${part.head} · indexed copy`;
    if (!source?.ok || !path || titlesOnlyAt(source.path, opts.fileAccess ?? null)) continue;
    const info = await stat(source.path).catch(() => null);
    part.head += ` · read_file: ${path}`;
    if (!info || (p.at && Math.trunc(info.mtimeMs) !== new Date(p.at).getTime())) {
      part.passage = info
        ? 'The file changed since this copy. Open it for its current contents.'
        : 'The file is no longer available at this path.';
      line.text = '';
    }
  }
  const ids = lines.filter((l) => l.cite.startsWith('passage:')).map((l) => l.cite);
  return {
    heading: 'What Uuli keeps, searched just now',
    lines,
    notes: [
      ...notes,
      ...(ids.length
        ? [`To read one whole text, call read_text with one of: ${ids.slice(0, 10).join(', ')}.`]
        : [])
    ]
  };
}

/** One whole text Uuli keeps, or the conversation around one message, by its passage id. */
export async function readWhole(id: string, gate: Gate): Promise<LiveRead> {
  const r = await readText(id, gate);
  const v = r.value;
  if (typeof v === 'string') return said(v);
  const parts =
    v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as { text?: unknown }).text)
      ? ((v as { text: unknown[] }).text.filter(isPassage) as PassagePart[])
      : [];
  if (!parts.length) return said('Nothing of that text can be read here.');
  const base = id.replace(/^passage:/, '');
  return {
    heading: 'One whole text Uuli keeps',
    lines: parts.map((p) => ({
      cite: `passage:${base}`,
      text: '',
      label: 'A text Uuli keeps, read whole',
      passage: p
    })),
    notes: []
  };
}
