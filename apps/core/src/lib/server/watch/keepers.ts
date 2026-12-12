// Keepers: the list Uuli keeps for the user, one row per thing, kept true over time. Why each
// rule is here: docs/decisions/2026-11-19_dates-uuli-keeps-stay-true.md.
import { excerpt } from './excerpt.ts';
import { beside, itemFound, itemSaid } from '../truth/formed.ts';
import { apply } from '../truth/apply.ts';
import type { ItemAnswer, ItemState } from '@uuli/contract';
import { randomUUID } from 'node:crypto';
import {
  addDays,
  atHour,
  clock as clockAt,
  dateWords,
  type Day,
  DAY_MS,
  dayOf,
  type Due,
  dueBucket,
  dueDay,
  dueEnd,
  dueFrom,
  dueStart,
  HOUR_MS,
  readDue,
  startOfDay,
  WEEKDAYS,
  weekdayOf
} from '@uuli/contract';
import type { AskRead } from '@uuli/models';
import type { Msg } from '@uuli/funnel';
import { embed, similarity } from '@uuli/models';
import { type Db } from '@uuli/memory';
import { PASSED, WAVE_OFF, type Reason, type WaveOff } from '#lib/keepers/types.ts';
import { copyBefore, holdUndo } from '../undo.ts';
import type { ItemRead } from '../reads/rules.ts';
import { standing } from '../truth/now.ts';
import { logYou } from '../you.ts';
import { judge } from '../core/door.ts';
import { YOU } from '../you.ts';
import { applyChange, type ChangeBy } from './item-state.ts';
import { eventsFor, linkEvent, type StandingEvent } from '../truth/linked-event.ts';
import { subjectWords, type Aim, type Candidate, type KeeperKind } from './extract.ts';
import type { SorterResult } from './sort.ts';
import { firstWords, scamCheck, scamTitle } from '../scams.ts';
import { setPersonZone, wallTimeIn, zoneCity } from '../life/place.ts';

export interface Keeper {
  id: string;
  kind: KeeperKind;
  title: string;
  detail: string | null;
  who: string | null;
  app: string | null;
  conversation: string | null;
  due: string | null;
  /** The day an all-day item is due on. Never set with `due`: the table's check refuses both. */
  due_day: Day | null;
  due_text: string | null;
  subject: string | null;
  status: 'open' | 'done' | 'dismissed' | 'maybe-changed' | 'past';
  confidence: 'heard' | 'repeated' | 'confirmed' | 'on-calendar';
  evidence: string[];
  history: HistoryLine[];
  found: string;
  checked: string | null;
  ask_again: boolean;
  sorter: 'rules' | 'ai' | 'you';
  /** The user took it on: by saying yes in the conversation, or with "I'll do it" in Uuli. */
  committed: boolean;
  /** The user's own words, when they answered in the conversation. */
  reply: string | null;
  reply_at: string | null;
  /** The user's message that said yes. */
  reply_id: string | null;
  /** The user's messages they said were not about this item. */
  not_replies: string[];
  /** When Uuli first kept it. */
  added: string;
  /** Kept by the one-time catch-up of what happened before Uuli started. */
  catchup: boolean;
  /**
   * Whose words the title is; every title write sets it. `them` covers someone else's message and
   * text the user picked. `reply` and `sorter` cannot stand in for it.
   */
  title_by: 'you' | 'them' | 'ai';
  /** "Ask me tomorrow": the slipping nudge leaves the item alone until then. */
  quiet_until: string | null;
  /** What the user's connected AI last changed over MCP, for Undo; null when nothing is pending. */
  ai_change: AiChange | null;
  /** Uuli's read of what the item is about (`reads/`), and what it was read from. */
  about?: ItemRead | null;
  about_key?: string | null;
  /** Who the line was aimed at, by the group gate; null on older rows. */
  aim: Aim | null;
  /** The group's name; null for a one to one. */
  channel: string | null;
  /** Why the user dismissed it, if they did. */
  reason: Reason | null;
  /** The item this one rests on and moves with (`keepers.rests_on`); null or absent for none. */
  rests_on?: string | null;
  /** Who it waits on now ('' for no one named); null or absent while it is the user's to do. */
  waiting_on?: string | null;
  /** The calendar's own id for the event the item is on; null or absent for none. */
  event_ref?: string | null;
  /** The words of its message the job rests on, found in that line; null or absent for none. */
  quote?: string | null;
  /** Uuli is not sure the item is the user's: it waits apart until they say. */
  unsure?: boolean;
}

/**
 * One line of an item's history. `doubt` marks a question Uuli asks before it plans on it: which
 * day it is, or whether it is done already.
 */
export interface HistoryLine {
  /** A follow-up belongs to the current handoff and never replaces the deadline. */
  checkIn?: Due | null;
  at: string;
  change: string;
  doubt?: 'day' | 'done';
  /** Only who holds it or when Uuli asks changed, so a draft for the item still fits. */
  status?: true;
  /** The answer the item state's writer set with this line (`applyChange`). */
  answer?: ItemAnswer;
  /**
   * An open item the watcher found may be the same job (`nearItem`): the card asks "Same as …?"
   * with Join and Keep both. Never joined without the tap.
   */
  same?: string;
  /** The user kept this item apart from the one `same` named (Keep both). */
  apart?: string;
  /**
   * With `doubt: 'day'`: the time was said on someone's own clock and Uuli does not know where
   * they are. The card asks, and the answer is kept for that person, by id (`setPersonZone`).
   */
  zone?: { person: string };
  /**
   * On a line that set the due: who set it. `you` is the user (on the list, in Change, in a chat);
   * `them` is someone's message or the calendar. Lines written before this field carry none.
   */
  dueBy?: 'you' | 'them';
}

/** One change the user's connected AI made over MCP. `before` holds what Undo puts back. */
export interface AiChange {
  kind: 'close' | 'due';
  at: string;
  /** For a close: done, or no longer needed. */
  how?: 'done' | 'not-needed';
  /** For a due change: the new due time, or null for none. */
  due?: string | null;
  /** The AI's own line about what it did, through the door. */
  note?: string;
  /** The truth layer's change it made (the user's word, by id), so Undo takes back exactly that. */
  truth?: number | null;
  before: {
    status: Keeper['status'];
    due: string | null;
    due_day: Day | null;
    ask_again: boolean;
  };
}

/** The rows still on the list, as SQL. Every reader of the open list uses this, not a copy. */
export const OPEN = `status in ('open', 'maybe-changed')`;
/** How far back the line before a promise is looked for, for its `detail`. */
const LINE_BEFORE_DAYS = 1;
/**
 * How long after its day a due is still in reach, overdue: past it, an open one-off is passed
 * (`refresh`). Read only from a stored due, never from words.
 */
export const OVERDUE_REACH_DAYS = 7;

/** Whether a stored due is still in reach: ahead, or ended within `OVERDUE_REACH_DAYS`. */
export const inReach = (due: Due, now: Date): boolean =>
  dueEnd(due).getTime() > now.getTime() - OVERDUE_REACH_DAYS * DAY_MS;

/** A due in the one date style (`dateWords`). History stores the words, so `now` is write time. */
export function sayWhen(due: Due, now: Date): string {
  return dateWords(due, now);
}

/**
 * A due for an AI to read, its weekday first ("Sat 5 Dec, 4 PM"), so the AI never works a weekday
 * out for itself.
 */
export function sayDay(due: Due, now: Date): string {
  return `${WEEKDAYS[weekdayOf(dueDay(due))].slice(0, 3)} ${dateWords(due, now)}`;
}

/** A due as the row's two columns, never both set (the table's check refuses it). Write both. */
function dueColumns(due: Due | null): { at: string | null; day: Day | null } {
  return {
    at: due && 'at' in due ? due.at : null,
    day: due && 'day' in due ? due.day : null
  };
}

/** The due the keepers route was sent, read by `readDue`. Anything unreadable throws. */
function dueSent(text: string | null | undefined): Due | null {
  if (!text) return null;
  const due = readDue(text);
  if (due === null) throw new Error(`Not a due date: ${text}`);
  return due === 'none' ? null : due;
}

/**
 * The kind a line is kept as: the sorter's, or the reader's with no sorter. The user's own line is
 * never an ask or a problem report, a fact of who wrote it: what the sorter calls one is their
 * answer to it, a promise.
 */
export function kindOf(c: Candidate, sorted?: SorterResult): KeeperKind {
  if (c.kind === 'scam') return 'scam';
  const asks = sorted?.kind === 'ask' || sorted?.kind === 'support';
  if (c.msg.fromMe) return asks ? 'promise' : (sorted?.kind ?? c.kind);
  return sorted?.kind ?? c.kind;
}

/** Why a message looks like a scam, as the first line of its warning's history. */
function scamWhy(c: Candidate): HistoryLine {
  const why = scamCheck(c.msg)?.why ?? (c.check ? c.why : undefined);
  return { at: c.msg.at, change: why ? `Why: it ${why}` : 'Why: your AI read it as a scam' };
}

/**
 * Keep a candidate: the user's answer to an open ask joins that ask; a line already kept is
 * nothing new; another scam in a conversation with an open warning joins it; anything else is a
 * new item. Returns the item's id, or null if dropped.
 *
 * With the sorter, its fields stand: the kind (save that the user's own line is never an ask of
 * them), the title, the due, who has it, where the user stands, and the open ask a reply answers
 * (`item`, by id). With no sorter, a reply answers an ask only as an inline reply to it (by id), and
 * is never a yes: it joins the ask as evidence and the ask waits on the user's press. No date is
 * read from the words: the card's picker sets one. A new item and a reply are written through the
 * list's one writer (`applyChange`), like a typed change.
 */
export async function keep(
  db: Db,
  c: Candidate,
  sorted?: SorterResult,
  now = new Date()
): Promise<string | null> {
  // An answer that did not check out (a due that is no ISO day, an item it was not shown): nothing.
  if (sorted?.refused) return null;
  // The link check's word stands whatever the sorter says, so Defender lists what chat calls one.
  const scam = c.kind === 'scam';
  if (sorted && !sorted.keep && !scam) return null;
  const kind = kindOf(c, sorted);
  // The same message read again (a backfill after a switch): nothing new to learn.
  const seen = await db.query<{ id: string }>(
    `select id from keepers where evidence ? $1 and kind = $2 limit 1`,
    [c.msg.id, kind]
  );
  if (seen.rows[0]) return seen.rows[0].id;
  const aiTitle = kind === 'scam' ? undefined : sorted?.title?.trim();
  // A scam's title names the message by its first words, never its link (`scamTitle`). The
  // sorter's title stands as it gave it; with no sorter, the sender's own line.
  const title =
    kind === 'scam'
      ? scamTitle({ names: firstWords(c.msg.text), ...(c.check ? { check: true } : {}) })
      : aiTitle
        ? aiTitle
        : c.title;
  // The reader's title is the sender's own line; the sorter's title is the AI's. Whose words the
  // title is comes from `fromMe`, never from the words.
  const titleBy: Keeper['title_by'] = aiTitle ? 'ai' : c.msg.fromMe ? 'you' : 'them';
  // The sorter's due stands, none included. With no sorter there is none: the picker sets it.
  const due: Due | null = sorted?.due ?? null;
  // The user's own answer to an open ask is about that ask, not a second item.
  if (kind === 'promise' && c.msg.fromMe) {
    const ask = await askAnswered(db, c, sorted);
    if (ask) {
      await replied(db, ask, c, sorted);
      return ask.id;
    }
  }
  // Another scam in a conversation with an open warning joins it, saying what came.
  if (kind === 'scam') {
    const open = await db.query<{ id: string }>(
      `select id from keepers where kind = 'scam' and ${OPEN} and conversation = $1
       order by found desc limit 1`,
      [c.msg.conversation]
    );
    if (open.rows[0]) {
      await heard(db, open.rows[0].id, c.msg.id, {
        at: c.msg.at,
        change: `Another like it: "${excerpt(c.msg.text, 160)}"`
      });
      return open.rows[0].id;
    }
  }
  // A day Uuli asks about before it plans on it: the sorter's doubt (the day disagrees with the
  // item it comes from, or a time on someone's own clock).
  const doubted: HistoryLine[] = sorted?.doubt
    ? [
        {
          at: c.msg.at,
          change: sorted.doubt.line,
          doubt: 'day',
          ...(sorted.doubt.person ? { zone: { person: sorted.doubt.person } } : {})
        }
      ]
    : [];
  const noted: HistoryLine[] = sorted?.note ? [{ at: c.msg.at, change: sorted.note }] : [];

  const id = `k:${c.msg.id}:${kind}`;
  // The user's own message: its words are the reply, and the line before it is what was asked.
  let detail: string | null = excerpt(c.msg.text, 600);
  let who: string | null = c.msg.fromMe ? null : (c.msg.sender ?? c.msg.conversationName ?? null);
  if (c.msg.fromMe) {
    // Read from the log, so a promise read late still shows what it answered.
    const before = await lineBefore(db, c.msg);
    detail = before ? await lineText(db, before.id) : null;
    if (detail) detail = excerpt(detail, 600);
    who = before?.who ?? c.msg.conversationName ?? null;
  }
  const mine = c.msg.fromMe && (kind === 'promise' || kind === 'remember');
  // The same job already open, by the near check a typed item passes (`nearItem`: the same person
  // when both name one, near in meaning, any kind): the card asks "Same as …?" with Join. Never
  // joined by a guess (docs/decisions/2026-12-09_your-list-item-has-one-state.md, part 9).
  const like = kind === 'scam' ? null : await nearItem(db, title, who).catch(() => null);
  const offered: HistoryLine[] = like
    ? [{ at: c.msg.at, change: `Maybe the same as "${excerpt(like.title, 80)}"`, same: like.id }]
    : [];
  const added = await addItem(db, {
    id,
    kind,
    title,
    detail,
    who,
    app: c.msg.app,
    conversation: c.msg.conversation,
    due,
    subject: subjectWords(`${title} ${c.msg.text}`).slice(0, 16).join(' '),
    evidence: [c.msg.id],
    found: c.msg.at,
    sorter: sorted ? 'ai' : 'rules',
    committed: mine,
    reply: mine ? excerpt(c.msg.text, 600) : null,
    reply_at: mine ? c.msg.at : null,
    ask_again: doubted.length > 0,
    title_by: titleBy,
    aim: c.aim ?? null,
    channel: c.msg.group ? (c.msg.conversationName ?? null) : null,
    history: kind === 'scam' ? [scamWhy(c)] : [...noted, ...doubted, ...offered],
    // The item a new one rests on and takes its date from: the dated item the sorter says its day
    // comes from, by id.
    rests_on: sorted?.dueFrom ?? null,
    // The words the job rests on, and whether the sorter was sure it is the user's. A scam is the
    // link check's, never unsure.
    quote: sorted?.quote ?? null,
    unsure: kind !== 'scam' && !!sorted?.unsure
  });
  if (!added) return id;
  // The calendar event the sorter named, by the id it was shown: the item is linked to it, so a
  // plan titled otherwise than its event still pairs (`refresh` reads the link first).
  if (sorted?.event) await linkEvent(db, id, sorted.event);
  // The item as its asker's claim (or the user's own), and who they are by id.
  await beside('a found item', () => itemFound(db, { id, kind, title, titleBy }, c.msg));
  // Who has it and where the user stands, as the sorter read the line, through the one writer:
  // "I'll chase accounts on Monday" from someone else waits on them. Only the user's own line
  // answers for the user.
  const after: Partial<ItemState> = {
    ...(sorted?.holder ? { holder: sorted.holder } : {}),
    ...(sorted?.answer && c.msg.fromMe ? { answer: sorted.answer } : {})
  };
  if (Object.keys(after).length)
    await applyChange(
      db,
      { item: id, after, because: excerpt(c.msg.text, 600) },
      {
        who: c.msg.fromMe ? 'you' : 'them',
        name: c.msg.sender ?? c.msg.conversationName ?? 'They',
        how: 'in a message',
        now: new Date(c.msg.at),
        undo: false,
        ...(c.msg.fromMe ? { truth: { action: 'list-message', only: ['answer'] } } : {})
      }
    );
  return id;
}

/**
 * The open ask a user's line answers, by id only: the one the sorter named (`item`), else the ask
 * an inline reply points at. Never by words, nearness or who spoke last. A reply the user unlinked
 * never pairs again.
 */
async function askAnswered(
  db: Db,
  c: Candidate,
  sorted: SorterResult | undefined
): Promise<Keeper | null> {
  if (sorted?.item) {
    const r = await db.query<Keeper>(
      `select * from keepers where id = $1 and kind in ('ask', 'support') and status = 'open'
         and not (not_replies ? $2)`,
      [sorted.item, c.msg.id]
    );
    return r.rows[0] ?? null;
  }
  if (!c.msg.replyTo) return null;
  const r = await db.query<Keeper>(
    `select * from keepers where kind in ('ask', 'support') and status = 'open'
       and conversation = $1 and evidence ? $2 and not (not_replies ? $3)
     order by found desc limit 1`,
    [c.msg.conversation, c.msg.replyTo, c.msg.id]
  );
  return r.rows[0] ?? null;
}

/**
 * The user's reply to an open ask, through the list's one writer. With the sorter, what it read
 * stands: done, the answer it gave (yes, no, maybe), the due it gave. With no sorter the reply is
 * no yes and no done: it joins the ask as evidence and the answer stays asked, for the user to
 * press.
 */
async function replied(
  db: Db,
  ask: Keeper,
  c: Candidate,
  sorted: SorterResult | undefined
): Promise<void> {
  const done = sorted?.status === 'done';
  const answer = sorted && !done ? sorted.answer : undefined;
  const after: Partial<ItemState> = {
    ...(done ? { status: 'done' as const } : {}),
    ...(answer ? { answer } : {}),
    ...(!done && sorted?.due ? { due: sorted.due } : {}),
    ...(!done && sorted?.holder ? { holder: sorted.holder } : {})
  };
  const said = `"${excerpt(c.msg.text, 160)}"`;
  const applied = await applyChange(
    db,
    { item: ask.id, after, because: excerpt(c.msg.text, 600) },
    {
      who: 'you',
      how: 'in the conversation',
      now: new Date(c.msg.at),
      line: c.msg.id,
      undo: false,
      truth: { action: 'list-message', only: ['answer', 'status'] },
      lines: { status: 'You said it was done in the conversation' },
      // A reply that says nothing the writer keeps is still heard: its words, on the card, and the
      // answer stays asked.
      ...(Object.keys(after).length
        ? {}
        : { before: [{ at: c.msg.at, change: `You replied: ${said}`, answer: 'asked' as const }] })
    }
  );
  // The reply's own bookkeeping: the first reply is the one "That wasn't about this" unlinks.
  if (!ask.committed)
    await heard(db, ask.id, c.msg.id, null, {
      reply: excerpt(c.msg.text, 600),
      at: c.msg.at,
      id: c.msg.id,
      confirmed: !!applied?.changed.length && (done || answer === 'yes')
    });
}

/**
 * A line heard about an item that changes none of its state: its id joins the evidence, with a
 * history line when one is given; the user's reply to it, kept as the item's reply.
 */
async function heard(
  db: Db,
  id: string,
  line: string,
  history: HistoryLine | null,
  reply?: { reply: string; at: string; id: string; confirmed: boolean }
): Promise<void> {
  await db.query(
    `update keepers set history = history || $2::jsonb,
       evidence = (select jsonb_agg(distinct e) from jsonb_array_elements(evidence || $3::jsonb) e),
       reply = coalesce($4, reply), reply_at = coalesce($5::timestamptz, reply_at),
       reply_id = coalesce($6, reply_id),
       confidence = case when $7 then 'confirmed' else confidence end
     where id = $1`,
    [
      id,
      JSON.stringify(history ? [history] : []),
      JSON.stringify([line]),
      reply?.reply ?? null,
      reply?.at ?? null,
      reply?.id ?? null,
      !!reply?.confirmed
    ]
  );
}

/** A new item's row, every column it starts with. */
interface NewItem {
  id: string;
  kind: KeeperKind;
  title: string;
  detail: string | null;
  who?: string | null;
  app: string | null;
  conversation?: string | null;
  due: Due | null;
  due_text?: string | null;
  subject: string;
  evidence: string[];
  found?: string;
  sorter: Keeper['sorter'];
  committed: boolean;
  reply?: string | null;
  reply_at?: string | null;
  catchup?: boolean;
  ask_again?: boolean;
  confidence?: Keeper['confidence'];
  title_by: Keeper['title_by'];
  aim?: Aim | null;
  channel?: string | null;
  history?: HistoryLine[];
  rests_on?: string | null;
  quote?: string | null;
  unsure?: boolean;
}

/**
 * Adds a new item's row, once: the one place a row is made, for a message's line (`keep`) and
 * anything typed or picked (`remember`). Its state after that is the one writer's. False when an
 * item with that id is already there.
 */
async function addItem(db: Db, k: NewItem): Promise<boolean> {
  const cols = dueColumns(k.due);
  const added = await db.query(
    `insert into keepers (id, kind, title, detail, who, app, conversation, due, due_text, due_day,
       subject, evidence, found, sorter, committed, reply, reply_at, catchup, ask_again, title_by,
       aim, channel, history, rests_on, confidence, quote, unsure)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12::jsonb,coalesce($13::timestamptz, now()),
       $14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb,$24,$25,$26,$27)
     on conflict (id) do nothing returning id`,
    [
      k.id,
      k.kind,
      k.title,
      k.detail,
      k.who ?? null,
      k.app,
      k.conversation ?? null,
      cols.at,
      k.due_text ?? null,
      cols.day,
      k.subject,
      JSON.stringify(k.evidence),
      k.found ?? null,
      k.sorter,
      k.committed,
      k.reply ?? null,
      k.reply_at ?? null,
      k.catchup ?? false,
      k.ask_again ?? false,
      k.title_by,
      k.aim ?? null,
      k.channel ?? null,
      JSON.stringify(k.history ?? []),
      k.rests_on ?? null,
      k.confidence ?? 'heard',
      k.quote ?? null,
      k.unsure ?? false
    ]
  );
  return added.rows.length > 0;
}

/**
 * The last line someone else sent before the user's line in its conversation, within
 * `LINE_BEFORE_DAYS`: a new promise's `detail`. Read from the log, not moments, which keep only two
 * days of others' words. The id is the message's own.
 */
async function lineBefore(
  db: Db,
  m: Pick<Msg, 'conversation' | 'at'>
): Promise<{ id: string; who: string | null; at: Date } | undefined> {
  const last = await db.query<{ id: string; who: string | null; at: Date }>(
    `select substr(id, length('messages:') + 1) as id, body->>'sender' as who, at from events
     where source = 'messages' and kind in ('message', 'alert')
       and body->>'conversation' = $1 and not coalesce((body->>'fromMe')::boolean, false)
       and at < $2 and at >= $2::timestamptz - make_interval(days => $3)
     order by at desc, seq desc limit 1`,
    [m.conversation, m.at, LINE_BEFORE_DAYS]
  );
  if (last.rows[0]) return last.rows[0];
  // A line in the day not yet in the log.
  const moment = await db.query<{ id: string; who: string | null; at: Date }>(
    `select id, who, at from moments where conversation = $1 and not from_me
       and at <= $2 and at >= $2::timestamptz - make_interval(days => $3) order by at desc limit 1`,
    [m.conversation, m.at, LINE_BEFORE_DAYS]
  );
  return moment.rows[0];
}

/**
 * A message's words: from the day's moments, else its kept passage, else the log while it still
 * holds them (the list reads a caught-up line before its passage is written). Null when none does.
 */
async function lineText(db: Db, id: string): Promise<string | null> {
  const r = await db.query<{ text: string | null }>(
    `select coalesce((select detail from moments where id = $1),
       (select text from passages where id = 'msg:' || $1),
       (select body->>'text' from events where id = 'messages:' || $1)) as text`,
    [id]
  );
  return r.rows[0]?.text ?? null;
}

/**
 * With no AI: lines the reader on this Mac read as moving or calling off a plan (`moved`,
 * `called_off`). Each open plan in the line's own conversation, found before it, may have
 * changed: it is marked so and asks, with the line beside it. Matched by conversation only, never
 * by words; nothing is moved or closed. With sorting on, the sorter names the item instead.
 */
export async function noticeChanges(db: Db, lines: { msg: Msg; read: AskRead }[]): Promise<number> {
  let n = 0;
  for (const { msg: m, read } of lines) {
    if (!read.kinds.includes('moved') && !read.kinds.includes('called_off')) continue;
    const plans = await db.query<Keeper>(
      `select * from keepers where ${OPEN} and kind = 'plan' and conversation = $1 and found <= $2
         and not (evidence ? $3)`,
      [m.conversation, m.at, m.id]
    );
    for (const k of plans.rows) {
      const who = m.fromMe ? 'You' : (m.sender ?? 'They');
      // A change with no new value: said beside the plan, settling nothing.
      await beside('a changed plan', () =>
        itemSaid(
          db,
          k.id,
          m,
          { slot: null, text: `${m.fromMe ? 'You' : 'They'} said it may have changed.` },
          { force: 'tentative' }
        )
      );
      // Reopening clears the AI's Undo, which would undo it. Their line is kept beside the plan,
      // so its card says what changed.
      await db.query(
        `update keepers set status = 'maybe-changed', ask_again = true,
           ai_change = case when status = 'maybe-changed' and ask_again then ai_change else null end,
           history = history || $2::jsonb, evidence = evidence || $3::jsonb where id = $1`,
        [
          k.id,
          JSON.stringify([
            { at: m.at, change: `${who} may have changed it: "${excerpt(m.text, 160)}"` }
          ]),
          JSON.stringify([m.id])
        ]
      );
      n++;
    }
  }
  return n;
}

/**
 * Whether the user's own word on an item's due (their `item.due` claim, bound to it by id) is this
 * time: then it stands over the calendar's.
 */
async function yourDue(id: string, at: number): Promise<boolean> {
  const said = await standing({ subjects: [`item:${id}`], slots: ['item.due'], sources: ['you'] });
  return said.some((c) => {
    const due = (c.value as { due?: { at?: string } | null } | null)?.due;
    return !!due?.at && Date.parse(due.at) === at;
  });
}

/**
 * A title the sorter wrote while it heard people by their labels ("Bring contact 2 £12.50") says
 * the name the user knows: the list is their own screen. Titles they typed are left as typed.
 */
export async function nameLabelledTitles(db: Db): Promise<void> {
  const r = await db.query<{ id: string; title: string }>(
    `select id, title from keepers
     where title_by is distinct from 'you' and title ~* '(^|[^[:alnum:]])contact [0-9]+'`
  );
  if (!r.rows.length) return;
  const { contactNames, withContactNames } = await import('../gate/names.ts');
  const labels = await contactNames();
  for (const k of r.rows) {
    const title = withContactNames(k.title, labels);
    if (title !== k.title)
      await db.query(`update keepers set title = $2 where id = $1`, [k.id, title]);
  }
}

/**
 * The occurrence of a linked event nearest a due, within the day and a half `eventsFor` pairs
 * in, or undefined. Further off, the row says where the calendar has it and the user picks
 * (`CalendarDiffers`), and a week's occurrence called off never moves the plan to the next week's.
 */
function linkedOccurrence(
  ref: string,
  due: number,
  events: readonly StandingEvent[]
): StandingEvent | undefined {
  return events
    .filter(
      (e) =>
        !e.cancelled &&
        e.eventId !== undefined &&
        String(e.eventId) === ref &&
        Math.abs(new Date(e.start).getTime() - due) <= 1.5 * DAY_MS
    )
    .sort(
      (a, b) =>
        Math.abs(new Date(a.start).getTime() - due) - Math.abs(new Date(b.start).getTime() - due)
    )[0];
}

/** "A message on Tue 8 Dec moved it ..." inside a sentence: its first letter small. */
const midSentence = (said: string) => said.charAt(0).toLowerCase() + said.slice(1);

/**
 * Keep every fact fresh: retire past plans, let the calendar confirm (and move) plans it agrees
 * with, and ask again before a date that was only heard once. `events` are the calendar's
 * occurrences as they stand (`calendarAsItStands`): a move a message or the user's word settled
 * in counts, so the list never keeps a time "Your calendar" no longer means
 * (docs/decisions/2026-12-08_the-list-and-the-calendar-read-one-time.md). A plan linked to an
 * event pairs with that event first, wherever it went; a date the user gave the plan themselves
 * (`pinsOf`) is never moved by it.
 */
export async function refresh(db: Db, events: StandingEvent[], now = new Date()): Promise<void> {
  await nameLabelledTitles(db);
  // A plan is past once its day has ended, at midnight, as the list reads it. Retiring it clears
  // the AI's Undo, which would bring it back as open.
  const today = startOfDay(now);
  await db.query(
    `update keepers set status = 'past', ask_again = false, ai_change = null
     where kind = 'plan' and ${OPEN}
       and (due < $1 or due_day < $2::date)`,
    [today.toISOString(), dayOf(today)]
  );

  // A one-off whose date has gone by is passed (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md):
  // the day after its day ends Uuli asks once whether it is done; a week on, with no answer, it
  // leaves the open list as passed, under "What's done", where the user can bring it back. Either
  // clears the AI's Undo. A catch-up item clears on its own instead (below).
  const dated = await db.query<
    Pick<Keeper, 'id' | 'due' | 'due_day' | 'history' | 'catchup' | 'ask_again'>
  >(
    `select id, due, due_day, history, catchup, ask_again from keepers
     where kind in ('ask', 'support', 'promise', 'remember') and ${OPEN}
       and (due is not null or due_day is not null)`
  );
  const gone = dated.rows.filter((k) => !inReach(dueFrom(k.due, k.due_day)!, now)).map((k) => k.id);
  if (gone.length)
    await db.query(
      `update keepers set status = 'past', ask_again = false, ai_change = null,
         history = history || $2::jsonb
       where id = any($1)`,
      [gone, JSON.stringify([{ at: now.toISOString(), change: PASSED.closed }])]
    );
  const thisDay = dayOf(now);
  for (const k of dated.rows) {
    const due = dueFrom(k.due, k.due_day)!;
    if (gone.includes(k.id) || k.catchup || k.ask_again || dueDay(due) >= thisDay) continue;
    const line = PASSED.ask(sayWhen(due, now));
    if (k.history.some((h) => h.change === line)) continue;
    await db.query(
      `update keepers set ask_again = true, ai_change = null, history = history || $2::jsonb
       where id = $1`,
      [k.id, JSON.stringify([{ at: now.toISOString(), change: line, doubt: 'done' }])]
    );
  }

  // A catch-up item clears once its date has passed, unless the user took it on. Clearing it
  // clears the AI's Undo too.
  const catchup = await db.query<Pick<Keeper, 'id' | 'due' | 'due_day'>>(
    `select id, due, due_day from keepers
     where catchup and not committed and kind in ('ask', 'support', 'scam') and ${OPEN}
       and (due is not null or due_day is not null)`
  );
  const passed = catchup.rows
    .filter((k) => dueBucket(dueFrom(k.due, k.due_day), now) === 'overdue')
    .map((k) => k.id);
  if (passed.length)
    await db.query(
      `update keepers set status = 'dismissed', ai_change = null, history = history || $2::jsonb
       where id = any($1)`,
      [
        passed,
        JSON.stringify([
          {
            at: now.toISOString(),
            change: 'Cleared: from before Uuli started, its date has passed'
          }
        ])
      ]
    );

  const plans = await db.query<Keeper>(
    `select * from keepers where kind = 'plan' and ${OPEN}
       and (due is not null or due_day is not null)`
  );
  // A date the user gave a plan themselves (their `item.due` word, as `pinsOf` reads it) stands:
  // the calendar never moves it.
  const pinned = new Set(
    plans.rows.length
      ? (
          await standing({
            subjects: plans.rows.map((k) => `item:${k.id}` as const),
            slots: ['item.due'],
            sources: ['you']
          }).catch(() => [])
        ).map((c) => c.subject.slice('item:'.length))
      : []
  );
  // Each plan's event by the one matcher (`eventsFor`): the same title, near its time.
  const paired = await eventsFor(
    plans.rows.flatMap((k) => {
      const due = dueFrom(k.due, k.due_day);
      return due ? [{ id: k.id, title: k.title, due }] : [];
    }),
    events
  );
  for (const k of plans.rows) {
    const kept = dueFrom(k.due, k.due_day);
    if (!kept) continue;
    const start = dueStart(kept);
    const due = start.getTime();
    const ev =
      (k.event_ref ? linkedOccurrence(k.event_ref, due, events) : undefined) ?? paired.get(k.id);
    if (ev) {
      // The plan and its event stay linked, so a later move of either one is seen. A link whose
      // event is gone takes the one it pairs with now (`linkEvent`).
      if (ev.eventId !== undefined && String(ev.eventId) !== k.event_ref)
        await linkEvent(db, k.id, String(ev.eventId));
      const moved = Math.abs(new Date(ev.start).getTime() - due) > HOUR_MS && !ev.allDay;
      // The user's own date stands: the row says where the calendar has it, with a Fix each way.
      if (moved && pinned.has(k.id)) continue;
      // The calendar has it at a nearby other time: never "on your calendar". The user's own word
      // stands when they told Uuli this time; otherwise Uuli shows both and asks. A time a
      // message moved the event to is said as that message, never as the calendar.
      const evAt = new Date(ev.start);
      if (!moved && !ev.allDay && 'at' in kept && evAt.getTime() !== due) {
        const yours = await yourDue(k.id, due);
        const change = yours
          ? `You told Uuli ${clockAt(start)}; ${ev.movedBy ? midSentence(ev.movedBy) : `your calendar still says ${clockAt(evAt)}`}`
          : ev.movedBy
            ? `${ev.movedBy} The message said ${clockAt(start)}. Which is right?`
            : `Your calendar says ${clockAt(evAt)}, the message said ${clockAt(start)}. Which is right?`;
        if (!k.history.some((h) => h.change === change))
          await db.query(
            `update keepers set checked = $2, history = history || $3::jsonb,
               confidence = case when $4 then 'confirmed' else confidence end,
               ask_again = case when $4 then ask_again else true end,
               ai_change = case when $4 or ask_again then ai_change else null end
             where id = $1`,
            [
              k.id,
              now.toISOString(),
              JSON.stringify([
                { at: now.toISOString(), change, ...(yours ? {} : { doubt: 'day' }) }
              ]),
              yours
            ]
          );
        continue;
      }
      // Moving the plan or settling its question clears the AI's Undo; agreeing with it leaves it.
      await db.query(
        `update keepers set confidence = 'on-calendar', ask_again = false, checked = $2,
           due = case when $3 then $4::timestamptz else due end,
           due_day = case when $3 then null else due_day end,
           ai_change = case when $3 or ask_again then null else ai_change end,
           history = case when $3 then history || $5::jsonb else history end
         where id = $1`,
        [
          k.id,
          now.toISOString(),
          moved,
          ev.start,
          JSON.stringify([
            {
              at: now.toISOString(),
              change: ev.movedBy ?? `Your calendar has it at ${sayWhen({ at: ev.start }, now)}`,
              dueBy: 'them'
            }
          ])
        ]
      );
      continue;
    }
    // Check-ins 30 and 7 days before, only for a date heard once: the card says "Uuli only heard
    // this once".
    if (k.confidence !== 'heard') continue;
    const days = (due - now.getTime()) / DAY_MS;
    const checked = k.checked ? new Date(k.checked).getTime() : 0;
    for (const window of [30, 7]) {
      if (days <= window && checked < due - window * DAY_MS) {
        // Asking again clears the AI's Undo, which would put the question away.
        await db.query(
          `update keepers set ask_again = true,
             ai_change = case when ask_again then ai_change else null end
           where id = $1`,
          [k.id]
        );
        break;
      }
    }
  }

  // A promise kept before the line it answered could be read gets that line once (empty when
  // there is none), so it says what it is about.
  const bare = await db.query<Pick<Keeper, 'id' | 'conversation' | 'found'>>(
    `select id, conversation, found from keepers where kind = 'promise' and detail is null
       and conversation is not null and ${OPEN} limit 50`
  );
  for (const k of bare.rows) {
    const at = new Date(k.found).toISOString();
    const before = await lineBefore(db, { conversation: k.conversation!, at });
    const text = before ? excerpt((await lineText(db, before.id)) ?? '', 600) : '';
    await db.query(`update keepers set detail = $2 where id = $1 and detail is null`, [k.id, text]);
  }
}

/** The hour "Ask me tomorrow" brings an item back, on the Mac's own clock. */
const QUIET_BACK_HOUR = 9;

/** When "Ask me tomorrow" ends: `QUIET_BACK_HOUR` on the calendar's next day. */
export function tomorrowMorning(now: Date): Date {
  return atHour(addDays(dayOf(now), 1), QUIET_BACK_HOUR);
}

/** What the user can answer about an item on Your list or Home. */
export const ACTIONS = [
  'quiet',
  'unlink',
  'clear-catchup',
  'clear-older',
  'done',
  'dismiss',
  'confirm',
  'reopen',
  'forget',
  'move',
  'commit',
  'uncommit',
  'due',
  'wait',
  'mine',
  'no',
  'apart',
  'yours'
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * The asks and problem reports a section's Clear takes: the catch-up's, or the week-old ones.
 * Never one Uuli is not sure of: those wait in their own section for the user's word.
 */
const clearable = (action: 'clear-catchup' | 'clear-older') =>
  `not committed and not unsure and kind in ('ask', 'support') and status in ('open', 'maybe-changed')
     and ${action === 'clear-catchup' ? 'catchup' : `not catchup and waiting_on is null and ${CHANGED_AT} < now() - interval '7 days'`}`;

/**
 * When an item last changed, in SQL, as `changedAt` reads it on a card: its newest history line,
 * else when it was found. An item changed this week is never "Older".
 */
const CHANGED_AT = `greatest(found, (select max((h->>'at')::timestamptz) from jsonb_array_elements(history) h))`;

/** Save the fields the user chose together, including an Undo for a check-in alone. */
export async function editTask(
  db: Db,
  id: string,
  action: 'edit-task' | 'handoff',
  text: string,
  due?: string | null
) {
  const name = text.trim();
  const handoff = action === 'handoff';
  if (
    !name ||
    name.length > (handoff ? 60 : 200) ||
    (handoff && name === 'you') ||
    (await judge(YOU, { title: name })).action === 'drop'
  )
    return null;
  const date = due === undefined ? undefined : dueSent(due);
  const copy = await copyBefore(db, [{ table: 'keepers', where: 'id = $1', params: [id] }]);
  const done = await applyChange(
    db,
    {
      item: id,
      because: '',
      after: handoff
        ? { holder: name }
        : { title: name, ...(date !== undefined ? { due: date } : {}) }
    },
    {
      who: 'you',
      how: 'on your list',
      now: new Date(),
      truth: { action: 'list-press' },
      undo: false,
      ...(handoff ? { checkIn: date ?? null } : {})
    }
  );
  if (
    !done ||
    done.held.length ||
    (!done.changed.length && (!handoff || done.before.status !== 'open'))
  )
    return null;
  return holdUndo(db, copy, {}, [done.truth]);
}

/** Apply the user's answer to an item; returns its Undo (`holdUndo`), or null for no change. */
export async function answer(
  db: Db,
  id: string,
  action: Action,
  due?: string | null,
  reason?: WaveOff
): Promise<string | null> {
  const copy = await copyBefore(db, [
    action === 'clear-catchup' || action === 'clear-older'
      ? { table: 'keepers', where: clearable(action) }
      : { table: 'keepers', where: 'id = $1', params: [id] }
  ]);
  // "Yes, it's mine" on an item Uuli was not sure of. Copied first, so Undo puts the question
  // back. It adds no history line, so a question the item still asks (which day) stays asked.
  // Any other press that changes the item answers it through the one writer (`applyChange`).
  if (action === 'yours') {
    await db.query(`update keepers set unsure = false where id = $1 and unsure`, [id]);
    return holdUndo(db, copy, {}, []);
  }
  const press = await pressOf(db, id, action, due, reason);
  if (press) {
    // A press that changes the item's state goes through the list's one writer: the row, its
    // history line and the user's word on the item, bound exactly. Undo takes back both.
    const done = await applyChange(
      db,
      { item: id, after: press.after, because: '' },
      {
        who: 'you',
        how: 'on your list',
        now: new Date(),
        truth: { action: 'list-press' },
        undo: false,
        ...press.by
      }
    );
    return holdUndo(db, copy, {}, [done?.truth ?? null]);
  }
  const truth = await change(db, id, action);
  return holdUndo(db, copy, {}, [truth]);
}

/**
 * The answer to "Where are they?" on an item whose time was said on someone's own clock: the zone
 * is kept for that person, by id, and the item's time moves from the Mac's clock to theirs, with
 * Undo. Null when the item asks no such thing or the zone is not one the runtime knows.
 */
export async function answerZone(db: Db, id: string, zone: string): Promise<string | null> {
  const r = await db.query<Keeper>(`select * from keepers where id = $1`, [id]);
  const k = r.rows[0];
  const person = k && [...k.history].reverse().find((h) => h.zone)?.zone?.person;
  if (!k || !person || !(await setPersonZone(person, zone))) return null;
  const due = dueFrom(k.due, k.due_day);
  // The time as it was given, on the sender's clock: the stored instant read on this Mac's clock.
  const was = due && 'at' in due ? new Date(due.at) : null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const wall = was ? `${dayOf(was)}T${pad(was.getHours())}:${pad(was.getMinutes())}` : null;
  const at = wall ? wallTimeIn(wall, zone) : null;
  const copy = await copyBefore(db, [{ table: 'keepers', where: 'id = $1', params: [id] }]);
  const done =
    at && at.getTime() !== was?.getTime()
      ? await applyChange(
          db,
          { item: id, after: { due: { at: at.toISOString() } }, because: '' },
          {
            who: 'you',
            how: `you said they are in ${zoneCity(zone)}`,
            now: new Date(),
            truth: { action: 'list-press', only: ['due'] },
            undo: false
          }
        )
      : null;
  // Asked and answered, whether or not the time moved.
  const truth = done?.changed.length ? done.truth : await change(db, id, 'confirm');
  return holdUndo(db, copy, {}, [truth]);
}

/**
 * A press on a list card as the item's state after it, for the one writer; null for a press that
 * changes no state (quiet, unlink, a clear of many, confirm, forget).
 */
async function pressOf(
  db: Db,
  id: string,
  action: Action,
  due: string | null | undefined,
  reason: WaveOff | undefined
): Promise<{ after: Partial<ItemState>; by?: Partial<ChangeBy> } | null> {
  const r = await db.query<Keeper>(`select * from keepers where id = $1`, [id]);
  const k = r.rows[0];
  if (!k) return null;
  const now = new Date();
  const picked = due === undefined ? undefined : dueSent(due);
  switch (action) {
    // Done acts on a closed item too: a passed or dismissed one under What's done can still be
    // marked done (`closedOk`, docs/decisions/2026-12-09_every-answer-reads-one-fact-sheet.md).
    case 'done':
      return { after: { status: 'done' }, by: { closedOk: true } };
    case 'dismiss': {
      const said = WAVE_OFF.find((w) => w.reason === reason);
      return {
        after: { status: 'dropped' },
        // With no reason (a row's Dismiss, a promise's Remove) it keeps none and adds no line.
        by: said
          ? { reason: said.reason, lines: { status: `You said: ${said.label}` } }
          : { reason: null, lines: { status: null } }
      };
    }
    case 'reopen':
      return { after: { status: 'open' } };
    // "I'll do it": a picked date replaces the old one, null clears it, undefined leaves it.
    case 'commit':
      return {
        after: { answer: 'yes', ...(picked !== undefined ? { due: picked } : {}) },
        by: { lines: { answer: 'You took it on in Uuli' } }
      };
    // Waiting on them, on whoever the item is with.
    case 'wait':
      return { after: { holder: k.who || 'them' }, by: { how: 'you said so on your list' } };
    // Mine again: the user's to do, so it sits with what they are on.
    case 'mine':
      return {
        after: { holder: 'you', ...(k.committed ? {} : { answer: 'yes' as const }) },
        by: { how: 'you said so on your list' }
      };
    // Say no: the ask stays open, not taken on, with the user's no as a note a draft reads.
    case 'no':
      return {
        after: { answer: 'no' },
        by: { then: [{ at: now.toISOString(), change: 'Your note: the answer is no.' }] }
      };
    // "Not on it" on something they said yes to in the conversation (or offered themselves)
    // retires it: there is no ask left waiting on them, and their yes must not read as "not a
    // yes yet". Something taken on only in Uuli goes back to waiting on them.
    case 'uncommit':
      return k.reply_id || (k.kind === 'promise' && !k.who)
        ? {
            // Not a yes any more, and off the list.
            after: { status: 'dropped', answer: 'asked' },
            by: {
              reason: 'not-mine',
              lines: { status: 'You said you are not on it any more' }
            }
          }
        : { after: { answer: 'asked' }, by: { lines: { answer: 'Back to waiting on you' } } };
    // New date, No date, and their Undo, which puts back a day as a day.
    case 'due':
      return {
        after: { due: picked ?? null },
        by: { lines: { due: picked ? `Due ${sayWhen(picked, now)}` : 'No due date' } }
      };
    // Another day and It moved change the date only: never how sure Uuli is that they agreed
    // (docs/decisions/2026-12-07_chat-edits-the-list.md, "Buttons").
    case 'move':
      return picked
        ? {
            after: { due: picked, status: 'open' },
            by: { checked: true, lines: { due: `You moved it to ${sayWhen(picked, now)}` } }
          }
        : null;
    default:
      return null;
  }
}

/**
 * Makes a press that changes no state: quiet, a clear of many, unlink, confirm or forget. Gives
 * the truth layer's change for Still on, the user's word that it is open.
 */
async function change(db: Db, id: string, action: Action): Promise<number | null> {
  const now = new Date().toISOString();
  // "Ask me tomorrow" touches only the quiet time and the history, never the title.
  if (action === 'quiet') {
    await db.query(
      `update keepers set quiet_until = $2, history = history || $3::jsonb where id = $1`,
      [
        id,
        tomorrowMorning(new Date(now)).toISOString(),
        JSON.stringify([
          { at: now, change: 'You asked Uuli to bring it up tomorrow', status: true }
        ])
      ]
    );
    return null;
  }
  if (action === 'clear-catchup' || action === 'clear-older') {
    await db.query(
      `update keepers set status = 'dismissed', reason = 'cleared', ai_change = null,
         history = history || $1::jsonb
       where ${clearable(action)}`,
      [JSON.stringify([{ at: now, change: 'You cleared it with the others' }])]
    );
    return null;
  }
  // "That wasn't about this": the yes is unlinked and never paired with this item again.
  if (action === 'unlink') {
    const r = await db.query<Keeper>(`select * from keepers where id = $1`, [id]);
    const k = r.rows[0];
    if (!k) return null;
    const yes = k.reply_id ?? [...k.evidence].reverse().find((e) => e !== k.evidence[0]) ?? null;
    await db.query(
      `update keepers set committed = false, kind = case when kind = 'promise' then 'ask' else kind end,
         reply = null, reply_at = null, reply_id = null, confidence = 'heard',
         not_replies = not_replies || $2::jsonb,
         evidence = (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(evidence) e where e <> to_jsonb($3::text)),
         history = history || $4::jsonb where id = $1`,
      [
        id,
        JSON.stringify(yes ? [yes] : []),
        yes ?? '',
        JSON.stringify([{ at: now, change: 'You said your reply was not about this' }])
      ]
    );
    return null;
  }
  // Keep both: the item stays apart from the one the watcher offered it as, and is not asked again.
  if (action === 'apart') {
    const r = await db.query<Pick<Keeper, 'history'>>(`select history from keepers where id = $1`, [
      id
    ]);
    const same = [...(r.rows[0]?.history ?? [])].reverse().find((h) => h.same)?.same;
    if (same)
      await db.query(`update keepers set history = history || $2::jsonb where id = $1`, [
        id,
        JSON.stringify([{ at: now, change: 'You kept it apart', apart: same, status: true }])
      ]);
    return null;
  }
  if (action === 'forget') await db.query(`delete from keepers where id = $1`, [id]);
  if (action !== 'confirm') return null;
  {
    await db.query(
      `update keepers set status = 'open', confidence = 'confirmed', ask_again = false, checked = $2,
         sorter = 'you', ai_change = null where id = $1`,
      [id, now]
    );
    // Still on: the user's word that it is open, as a press always said it.
    return apply('list-press', [
      {
        op: 'add',
        claim: {
          subject: `item:${id}`,
          slot: 'item.status',
          value: { status: 'open' },
          text: 'You said it is still open.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ])
      .then((done) => done.change)
      .catch((e: unknown) => {
        console.error('uuli: could not keep a list press as a claim', e);
        return null;
      });
  }
}

/**
 * A thing the user asked Uuli to remember. It passes the door first; when held, nothing is kept and
 * `held` names the category. `evidence` is the id of the `you` event holding its words. The same
 * words already open on the user's side of the list (`sameWordsItem`) are not added twice: that
 * item answers, with no Undo. The same job in other words is always a new item: meaning never
 * joins on its own, and a caller with someone to ask offers "Same as …?" (`nearItem`).
 */
export async function remember(
  db: Db,
  text: string,
  opts: {
    app?: string;
    context?: string;
    /** A time as ISO text, or a due the AI or the picker gave. */
    due?: string | Due;
    /** The user typed it. Otherwise it is picked text, which may be someone else's words. */
    typed?: boolean;
    /** The list item it rests on and moves with (`keepers.rests_on`). */
    restsOn?: string | null;
    /** The title, when it is not the words themselves (the AI's title for them). */
    title?: string;
  } = {}
): Promise<
  { ok: true; id: string; undo: string | null; already?: true } | { ok: false; held: string }
> {
  const detail = opts.context == null ? null : excerpt(opts.context, 2000);
  const app = opts.app ?? null;
  const due: Due | null = typeof opts.due === 'string' ? { at: opts.due } : (opts.due ?? null);
  const title = excerpt(opts.title?.trim() || text, 200);
  // The event holds the whole line, not just the title, so the door judges every word.
  const logged = await logYou('remember', { text, app, context: detail, due: opts.due ?? null });
  if (!logged.id) return { ok: false, held: logged.withheld[0]?.category ?? 'custom' };
  // Already there in the same words: that item answers, and the user is told so rather than
  // seeing nothing happen.
  const same = await sameWordsItem(db, title, due);
  if (same) return { ok: true, id: same, undo: null, already: true };
  // Random, not the time: two Remembers in the same millisecond each get their own row.
  const id = `k:remember:${randomUUID()}`;
  await addItem(db, {
    id,
    kind: 'remember',
    title,
    detail,
    app,
    due,
    subject: subjectWords(text).join(' '),
    confidence: 'confirmed',
    sorter: 'you',
    committed: true,
    evidence: [logged.id],
    title_by: opts.typed === true ? 'you' : 'them',
    rests_on: opts.restsOn ?? null
  });
  // Its Undo takes the new row away, unless it was changed since.
  return { ok: true, id, undo: await holdUndo(db, new Map(), { keepers: [id] }) };
}

/**
 * How close in meaning two items' words must be for `nearItem` to offer them as one job, and for a
 * note and a Listed line of one answer to be one task (`sameInTurn` in `noted.ts`). Never a join
 * on its own across the list. Its table: `test/floors/same-item.ts`.
 */
export const SAME_ITEM = 0.87;
/** Words as "the same words" compares them: case, spacing and punctuation aside. */
export const sameWords = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * The open item on the user's side of the list (theirs to do) in the same words as `title`, case,
 * spacing and punctuation aside, with no day that differs from `due`'s; else null. Never by
 * meaning: "Book a hotel in Porto" is not "Book flights to Porto", however near they score
 * (`test/floors/same-item.ts`), and an item a guess joined would be lost from the list
 * (docs/decisions/2026-12-09_your-list-item-has-one-state.md).
 */
export async function sameWordsItem(
  db: Db,
  title: string,
  due: Due | null
): Promise<string | null> {
  const key = sameWords(title);
  if (!key) return null;
  const r = await db.query<{ id: string; title: string; due: Date | null; due_day: string | null }>(
    `select id, title, due, due_day::text as due_day from keepers
     where status in ('open', 'maybe-changed') and kind <> 'scam' and committed
     order by added desc limit 400`
  );
  const day = due ? dueDay(due) : null;
  const found = r.rows.find((k) => {
    if (sameWords(k.title) !== key) return false;
    const theirs = dueFrom(k.due ? new Date(k.due).toISOString() : null, k.due_day);
    return !day || !theirs || dueDay(theirs) === day;
  });
  return found?.id ?? null;
}

/**
 * The open item that may be the same job as these words, with the same person when both name one,
 * on any day: the nearest in meaning at `SAME_ITEM` or more, else null. Never joined by itself:
 * the caller offers "Same as …? Join / Keep both", so a wrong guess costs one tap. Never a scam,
 * nor the item `not` (the one just made).
 */
export async function nearItem(
  db: Db,
  title: string,
  who: string | null,
  opts: { not?: string } = {}
): Promise<{ id: string; title: string } | null> {
  const r = await db.query<{ id: string; title: string; who: string | null }>(
    `select id, title, who from keepers
     where status in ('open', 'maybe-changed') and kind <> 'scam' and id is distinct from $1
     order by added desc limit 400`,
    [opts.not ?? null]
  );
  const first = (s: string | null) => s?.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const near = r.rows.filter((k) => !who || !k.who || first(k.who) === first(who));
  if (!near.length) return null;
  const [mine, ...theirs] = await embed([title, ...near.map((k) => k.title)]);
  let best: { k: (typeof near)[number]; score: number } | null = null;
  theirs.forEach((v, i) => {
    const score = similarity(mine, v);
    if (score >= SAME_ITEM && (!best || score > best.score)) best = { k: near[i], score };
  });
  const got = best as { k: (typeof near)[number]; score: number } | null;
  return got ? { id: got.k.id, title: got.k.title } : null;
}

/** An .ics file for a plan, so Calendar can add it after the user says yes. */
export function ics(k: Keeper): string {
  const stamp = (d: Date) =>
    d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
  const start = new Date(k.due ?? Date.now());
  // An all-day item ends on the next date, counted in dates: 24 hours fails across a clock change.
  const allDay = k.due_day;
  const digits = (d: Day) => d.replaceAll('-', '');
  const esc = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Uuli//EN',
    'BEGIN:VEVENT',
    `UID:${k.id.replace(/[^\w-]/g, '')}@uuli.local`,
    `DTSTAMP:${stamp(new Date())}`,
    allDay ? `DTSTART;VALUE=DATE:${digits(allDay)}` : `DTSTART:${stamp(start)}`,
    allDay
      ? `DTEND;VALUE=DATE:${digits(addDays(allDay, 1))}`
      : `DTEND:${stamp(new Date(start.getTime() + HOUR_MS))}`,
    `SUMMARY:${esc(k.title)}`,
    k.detail
      ? `DESCRIPTION:${esc(`From ${k.who ?? 'a message'} in ${k.app ?? 'a chat'}: ${k.detail}`)}`
      : '',
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean);
  return lines.join('\r\n') + '\r\n';
}
