// The one path into Your list (docs/decisions/2026-12-08_one-path-into-your-list.md). Every input
// takes the same two steps:
//
//   1. Find: which open item is this line about (its people, its thread, its job, its date)?
//      With "Let my AI sort what Uuli flags" on (the default), the user's AI reads every new line
//      from messages and mail in batches, with the open items' titles (`sortWithAgent` in
//      sort.ts); the Mac checks what it returns. Off, with no AI, or on a failed call, nothing
//      finds an item by words: a message's line is new or nothing (`keep` in keepers.ts, by ids
//      only), and a typed line is a new item.
//   2. Apply: what is true of that item after the line, only the fields it changes (its status,
//      who has it, where the user stands, its date, its title), never a verb. `apply` below gives
//      it to the list's one writer (`applyChange` in item-state.ts) for an item already on the
//      list; a new item is made by its maker, `keep` for a message line and `remember` for
//      anything the user typed.
//
// Who calls it:
// - a message or mail: processors/commitments.ts (`sortLines`, and `readOnMac` with no AI);
// - the Add box: routes/api/remember (`addTyped`), the same as saying it in chat;
// - a chat's add_item and Listed line, and Your AI's capture: `remember`, which answers with an
//   item in the same words (`sameWordsItem`), never one near in meaning;
// - Change… on an item: edit.ts, which may also say another item is the same thing (`merge`);
// - an answer to Uuli's own question about an item, and a calendar change to an item: call
//   `apply` with the item's id and the state after.
//
// An item is built from its evidence: each line that attaches joins `evidence` and its history,
// and the title and date are worked out again from it, the latest line winning. What the user set
// themselves (a date they gave, words they typed or a rename) is pinned (`pinsOf`): a later line
// from someone else cannot undo it, and the history says what they said instead.
import { excerpt } from './excerpt.ts';
import {
  DAY_MS,
  dayOf,
  dueDay,
  dueFrom,
  dueStart,
  HOUR_MS,
  type AccessChoice,
  type Due,
  type Holder,
  type ItemAnswer,
  type ItemState,
  type ItemStatus
} from '@uuli/contract';
import { looksLikeOneTimeCode, looksSecret, type Msg } from '@uuli/funnel';
import { memory, type Db } from '@uuli/memory';
import { embed, similarity } from '@uuli/models';
import { judge } from '../core/door.ts';
import { openGate } from '../gate/index.ts';
import { apply as truthApply } from '../truth/apply.ts';
import { listRow, listRows } from '../truth/list.ts';
import { copyBefore, holdUndo, joinUndo } from '../undo.ts';
import { editKeeper } from './edit.ts';
import { answer, nearItem, remember } from './keepers.ts';
import { sortWithAgent } from './sort.ts';
import { watchState } from './state.ts';
import { applyChange, type Applied } from './item-state.ts';
import { beside, itemSaid } from '../truth/formed.ts';
import { pinsOf } from './pins.ts';
import { YOU } from '../you.ts';
import type { KeeperKind } from './extract.ts';
import { OPEN, sayDay, type Keeper } from './keepers.ts';
import type { OpenItem } from './sort.ts';

/** Where a line came from. */
export type ListSource =
  'message' | 'mail' | 'chat' | 'listed' | 'box' | 'change' | 'answer' | 'calendar';

/** One line on its way in. `id` is the message's id, or the `you` event's for a typed line. */
export interface ListLine {
  id: string;
  text: string;
  /** When it was said, as ISO text. */
  at: string;
  /** The user's own words. */
  fromMe: boolean;
  /** Who said it, when not the user. */
  who: string | null;
  source: ListSource;
  conversation?: string | null;
}

/**
 * What step 1 found for a line: the item it is about, and what is true of it after the line, only
 * the fields the line changes (the item state, `ItemState`). No item and no `none` is a new thing.
 */
export interface Found {
  /** The item's id, or null for a new thing or nothing. */
  item: string | null;
  /** Nothing for the list. */
  none?: true;
  /** Done or dropped closes it (from someone else Uuli asks); open opens a closed one again. */
  status?: ItemStatus;
  /** The job's title as it stands after this line, when the finder gave one. */
  title?: string | null;
  /** The date the line gives the item; null for none said, undefined to leave it alone. */
  due?: Due | null;
  kind?: KeeperKind;
  /** Who has the job after the line: `you`, or a person's name, which is how an item waits. */
  holder?: Holder;
  /** Where the user stands with whoever asked, after the line. */
  answer?: ItemAnswer;
  /**
   * A question for the item's card before Uuli plans on the due the line gave: the day disagrees
   * with the item it comes from, or a time on the sender's own clock (`person`, by id).
   */
  doubt?: { line: string; person?: string };
  /** Who found it: the user's AI, or the rules on the Mac. */
  by: 'ai' | 'rules';
}

export { pinsOf, type Pins } from './pins.ts';

/**
 * A title from the AI as the list may keep it: as the AI gave it, when it holds no secret, no
 * one-time code and nothing a never-store rule names. Null when it fails any of these: the rules'
 * title stands. Its words are never rewritten.
 */
export async function checkedTitle(title: string | null | undefined): Promise<string | null> {
  const t = title?.trim() ?? '';
  if (!t || looksSecret(t) || looksLikeOneTimeCode(t)) return null;
  const door = await judge(YOU, { title: t });
  return door.action === 'drop' ? null : t;
}

/** Whether two dues are the same: a day matches any time that day, two times within the hour. */
function sameDue(a: Due, b: Due): boolean {
  if ('day' in a || 'day' in b) return dueDay(a) === dueDay(b);
  return Math.abs(dueStart(a).getTime() - dueStart(b).getTime()) <= HOUR_MS;
}

/** Who said a line, as the history names them. */
const whoSaid = (line: ListLine) => (line.fromMe ? 'You' : (line.who ?? 'They'));

/**
 * Step 2 for an item already on the list: the line's state after, through the one writer. Returns
 * the item's id when the line changed or joined it, else null (the item is gone or closed, or the
 * line is new or nothing, which are not this function's: a new item is its maker's).
 */
export async function apply(
  db: Db,
  line: ListLine,
  found: Found,
  now = new Date()
): Promise<string | null> {
  if (!found.item || found.none) return null;
  if (found.status === 'done' || found.status === 'dropped')
    return closeFrom(db, found.item, line, found.status);
  return attach(db, found.item, line, found, now);
}

/** Where a line was said, for the item's history. */
const howSaid = (line: ListLine) =>
  line.source === 'box'
    ? 'you said so in Your list'
    : `${line.fromMe ? 'you' : whoSaid(line)} said "${excerpt(line.text, 160)}"`;

/**
 * A line joins an item: its id goes into the evidence, its words into the history, and what it
 * says is true after goes through the one writer (`applyChange`): its date and title read again,
 * the latest line winning unless the user pinned them, who has it (anyone may say someone else
 * has it now; only the user takes it back), and where the user stands (only their own words).
 * Reopens an item marked "may have changed" once a new date settles it.
 */
export async function attach(
  db: Db,
  id: string,
  line: ListLine,
  said: Pick<Found, 'title' | 'due' | 'holder' | 'answer' | 'doubt'>,
  now = new Date()
): Promise<string | null> {
  const r = await db.query<Keeper>(`select * from keepers where id = $1 and ${OPEN}`, [id]);
  const k = r.rows[0];
  if (!k) return null;
  const seen = k.evidence.includes(line.id);
  const wrote = seen
    ? []
    : [{ at: line.at, change: `${whoSaid(line)} wrote: "${excerpt(line.text, 160)}"` }];
  // A day the AI was unsure of asks on the card before Uuli plans on it.
  const asked = said.doubt
    ? [
        {
          at: line.at,
          change: said.doubt.line,
          doubt: 'day' as const,
          ...(said.doubt.person ? { zone: { person: said.doubt.person } } : {})
        }
      ]
    : [];
  const was = dueFrom(k.due, k.due_day);
  // The same day, or two times within the hour, is no move.
  const due = said.due && (!was || !sameDue(said.due, was)) ? said.due : undefined;
  const title = await checkedTitle(said.title);
  const after: Partial<ItemState> = {
    ...(due ? { due } : {}),
    ...(title ? { title } : {})
  };
  // A name as holder waits on them, through the door as anything the user types; else the item's
  // own person. Only the user's own words take it back or answer for them.
  if (said.holder !== undefined && said.holder !== 'you') {
    const named = said.holder.trim();
    const passes = named ? (await judge(YOU, { title: named })).action !== 'drop' : false;
    after.holder = (passes && named) || k.who || 'them';
  } else if (said.holder === 'you' && line.fromMe) after.holder = 'you';
  if (said.answer && said.answer !== 'none' && line.fromMe) after.answer = said.answer;
  const done = await applyChange(
    db,
    { item: id, after, because: excerpt(line.text, 600) },
    {
      who: line.fromMe ? 'you' : 'them',
      name: whoSaid(line),
      how: howSaid(line),
      now: new Date(line.at),
      line: line.id,
      before: [...wrote, ...asked],
      titleBy: 'ai',
      // A message's own words are kept as that person's (`itemSaid` below); who has it and where
      // the user stands are the user's word.
      truth: { action: `list-${line.source}`, only: ['holder', 'answer'] },
      undo: false
    }
  );
  if (!done) return null;
  if (asked.length) await db.query(`update keepers set ask_again = true where id = $1`, [id]);
  if (!seen || done.changed.length || done.kept.length) await moreHeard(db, id, !!due);
  // A new date from a message is that person's word on the item, bound to it by id: the truth
  // layer settles it over the older one.
  if (done.changed.includes('due') && due && (line.source === 'message' || line.source === 'mail'))
    await beside('a later line', () =>
      itemSaid(db, k.id, line, { slot: 'item.due', value: { due } })
    );
  return k.id;
}

/** A line heard again about an item: "heard" becomes "repeated", unless the date just moved. */
async function moreHeard(db: Db, id: string, moved: boolean): Promise<void> {
  if (moved) return;
  await db.query(
    `update keepers set confidence = 'repeated' where id = $1 and confidence = 'heard'`,
    [id]
  );
}

/**
 * A line says an item is done or called off. The user's own word closes it; someone else's only
 * asks "Looks done. Clear it?", since they cannot settle the user's side.
 */
async function closeFrom(
  db: Db,
  id: string,
  line: ListLine,
  status: 'done' | 'dropped'
): Promise<string | null> {
  const r = await db.query<Keeper>(`select * from keepers where id = $1 and ${OPEN}`, [id]);
  const k = r.rows[0];
  if (!k) return null;
  const said = `"${excerpt(line.text, 160)}"`;
  if (line.fromMe) {
    await beside('a done', () =>
      itemSaid(db, k.id, line, {
        slot: 'item.status',
        value: { status: status === 'done' ? 'done' : 'dismissed' }
      })
    );
    await applyChange(
      db,
      { item: k.id, after: { status }, because: excerpt(line.text, 600) },
      {
        who: 'you',
        how: `you said ${said}`,
        now: new Date(line.at),
        line: line.id,
        lines: {
          status: status === 'done' ? `Done: you said ${said}` : `Off your list: you said ${said}`
        },
        undo: false
      }
    );
    return k.id;
  }
  await beside('a looks-done', () =>
    itemSaid(
      db,
      k.id,
      line,
      { slot: 'item.status', value: { status: 'done' } },
      { force: 'tentative' }
    )
  );
  await db.query(
    `update keepers set ask_again = true, ai_change = null, history = history || $2::jsonb,
       evidence = (select jsonb_agg(distinct e) from jsonb_array_elements(evidence || $3::jsonb) e)
     where id = $1`,
    [
      k.id,
      JSON.stringify([
        { at: line.at, change: `${whoSaid(line)} wrote after: ${said}`, doubt: 'done' }
      ]),
      JSON.stringify([line.id])
    ]
  );
  return k.id;
}

/** The most open items one finding call is shown. */
const ITEMS_SHOWN = 30;

/**
 * The open items a batch of lines may be about, nearest first: those in the lines' own
 * conversations (by id), then those nearest a line in meaning, then the soonest due. No word of
 * a line is read: the sorter's AI says which item a line is about. With no embedder, the order is
 * by conversation and due alone. Scams are never shown: the scam check alone keeps them.
 */
export async function openItemsFor(
  lines: { text: string; conversation?: string | null }[],
  now = new Date()
): Promise<OpenItem[]> {
  // The open list as it stands, settled by the truth layer, never the rows around it.
  const open = (await listRows({ status: 'open', unsure: true }, { now })).filter(
    (k) => k.kind !== 'scam'
  );
  const convs = new Set(lines.map((l) => l.conversation).filter(Boolean));
  const near = await nearestByMeaning(
    lines.map((l) => l.text),
    open.map((k) => k.title)
  );
  // A conversation of its own outranks any meaning (a cosine is at most 1).
  const score = (k: Keeper, i: number) =>
    (k.conversation && convs.has(k.conversation) ? 10 : 0) + (near[i] ?? 0);
  const due = (k: Keeper) =>
    dueFrom(
      k.due ? new Date(k.due).toISOString() : null,
      k.due_day ? String(k.due_day).slice(0, 10) : null
    );
  return open
    .map((k, i) => ({ k, s: score(k, i) }))
    .sort(
      (a, b) =>
        b.s - a.s ||
        (due(a.k) ? dueStart(due(a.k)!).getTime() : Infinity) -
          (due(b.k) ? dueStart(due(b.k)!).getTime() : Infinity)
    )
    .slice(0, ITEMS_SHOWN)
    .map(({ k }) => ({
      id: k.id,
      kind: k.kind,
      title: k.title,
      mine: k.title_by === 'you',
      who: k.who,
      due: due(k) ? sayDay(due(k)!, now) : null,
      at: due(k)
    }));
}

/**
 * For each title, its nearest line in meaning (a cosine on the English model's scale), or none
 * when the embedder cannot run: the order then rests on ids and dues alone.
 */
async function nearestByMeaning(lines: string[], titles: string[]): Promise<number[]> {
  if (!lines.length || !titles.length) return [];
  try {
    const v = await embed([...lines, ...titles]);
    const said = v.slice(0, lines.length);
    return v.slice(lines.length).map((t) => Math.max(...said.map((l) => similarity(l, t))));
  } catch (e) {
    console.error('uuli: the open items could not be put in order by meaning', e);
    return [];
  }
}

/** How far back an item closed may be for a typed line to open it again (`reopen`). */
const REOPEN_DAYS = 7;
/** The most closed items one Add box call is shown. */
const CLOSED_SHOWN = 10;

/**
 * The items done, taken off or passed (a one-off whose date went by unclosed, never a plan) in the
 * last `REOPEN_DAYS`, newest first, as the finder is shown
 * them, each saying how and when it closed. The Add box shows them after the open items, so "the
 * deposit isn't done" can open its item again. Never a scam, nor an item that joined another.
 */
export async function closedItemsFor(now = new Date()): Promise<OpenItem[]> {
  const db = (await memory()).db;
  const since = new Date(now.getTime() - REOPEN_DAYS * DAY_MS).toISOString();
  const r = await db.query<{ id: string; last: string }>(
    `select id, history->-1->>'at' as last from keepers
     where (status in ('done', 'dismissed') or (status = 'past' and kind <> 'plan'))
       and kind <> 'scam' and reason is distinct from 'cleared'
       and history->-1->>'at' >= $1
     order by history->-1->>'at' desc limit $2`,
    [since, CLOSED_SHOWN]
  );
  if (!r.rows.length) return [];
  const last = new Map(r.rows.map((x) => [x.id, x.last]));
  // As the truth layer settles them: one a later word opened again is not closed.
  const rows = await listRows({ ids: [...last.keys()] }, { now });
  return rows
    .filter((k) => k.status === 'done' || k.status === 'dismissed' || k.status === 'past')
    .sort((a, b) => (last.get(b.id) ?? '').localeCompare(last.get(a.id) ?? ''))
    .map((k) => {
      const due = dueFrom(
        k.due ? new Date(k.due).toISOString() : null,
        k.due_day ? String(k.due_day).slice(0, 10) : null
      );
      const when = sayDay({ day: dayOf(new Date(last.get(k.id)!)) }, now);
      return {
        id: k.id,
        kind: k.kind,
        title: k.title,
        mine: k.title_by === 'you',
        who: k.who,
        due: due ? sayDay(due, now) : null,
        at: due,
        closed: `${k.status === 'done' ? 'done' : k.status === 'past' ? 'passed' : 'taken off'} ${when}`
      };
    });
}

/** What the Add box did: a new item, or a change to one already there, with its Undo. */
export type Typed =
  | {
      ok: true;
      id: string;
      undo: string | null;
      already?: true;
      /** The line to show: what changed, and for a line that said several things, each. */
      changed?: string;
      /** A line that said several things: what became of each, in the order typed. */
      parts?: TypedPart[];
      /**
       * The open item the new one may be the same job as: shown as "Same as …? Join / Keep both"
       * (Join is `joinItems`), never joined by a guess.
       */
      same?: { id: string; title: string };
    }
  | { ok: false; held: string };

/** One of several things a typed line said, and what became of it. */
export interface TypedPart {
  /** Its words, as typed. */
  words: string;
  /** The item it made or changed; null when nothing was kept for it. */
  id: string | null;
  /** Uuli's line for it: what it did, or why not. */
  said: string;
  /** Whether anything changed for it. */
  done: boolean;
}

/** What step 1 found for one thing a typed line says, with its own words. */
export interface TypedFind extends Found {
  words: string;
}

/**
 * The Add box, through the one path, as saying it in chat would be. Step 1: with sorting on, the
 * user's AI reads the line beside the open items and says which one it is about (one call, in the
 * ledger as a change the user asked for). Off, or on a failed call, the line is one new item in
 * its words as typed, with no date read from them: the card's picker sets one. Step 2: a change to
 * that item (moved or renamed through Change…'s own writer, closed as Done, waiting on them, or an
 * item closed lately opened again), else a new item, titled by the AI's checked title
 * (`checkedTitle`) with the AI's ISO due. What the AI read as nothing for the list adds nothing,
 * and the line says so; an answer that did not check out adds nothing either. A line that says several things ("Paid Gary. Brian
 * wants the scales back. The tea is the 19th now.") is each of them in turn, with one Undo for all,
 * and the line it answers says what it did with each and what it could not.
 */
export async function addTyped(text: string, now = new Date()): Promise<Typed> {
  const found = await findTyped(text, now).catch(() => null);
  // An answer whose due or item did not check out: nothing is written, and the box says so.
  if (found === 'refused') return { ok: true, id: '', undo: null, changed: REFUSED_SAID };
  // With no AI reading it, the whole line is one new item, its words as typed and no date read
  // from them: a change to an item is made on its card.
  const finds = onePerItem(found ?? [{ item: null, by: 'rules', words: text }]);
  if (finds.length > 1) return typedParts(finds, now);
  return typedOne(text, finds[0] ?? { item: null, by: 'rules', words: text }, now);
}

/**
 * Parts that name the same item are one change: each part's holder, answer, status, date and title
 * go to the list's writer together, a later part's field over an earlier one's. A line that says
 * "no" and another thing about one item is never split into a no and a rename (Arjun, eval 16).
 */
export function onePerItem(finds: TypedFind[]): TypedFind[] {
  const out: TypedFind[] = [];
  for (const f of finds) {
    const same = f.item && !f.none ? out.find((o) => o.item === f.item && !o.none) : undefined;
    if (!same) {
      out.push({ ...f });
      continue;
    }
    same.words = `${same.words} ${f.words}`;
    if (f.by === 'ai') same.by = 'ai';
    for (const key of ['status', 'title', 'due', 'holder', 'answer', 'kind'] as const)
      if (f[key] !== undefined) (same as unknown as Record<string, unknown>)[key] = f[key];
  }
  return out;
}

/** One thing typed: a change to the item it is about, else a new item (`typedNew`). */
async function typedOne(text: string, found: Found, now: Date): Promise<Typed> {
  if (found.none)
    return { ok: true, id: '', undo: null, changed: noneSaid(`"${shortTitle(text)}"`) };
  const changed = await typedChange(text, found, now);
  if (changed) return changed;
  const made = await typedNew(text, found, now);
  return made.ok && made.same ? { ...made, changed: `Added. ${sameSaid(made.same.title)}` } : made;
}

/** The offer the box shows beside a new item that may be one already listed. */
const sameSaid = (title: string) => `Same as "${shortTitle(title)}"?`;

/** What the box says when the AI's reading of a line did not check out. */
const REFUSED_SAID = "Nothing added: your AI's reading of it did not check out. Try again.";

/** What the box says for a thing the AI read as nothing for the list. */
const noneSaid = (quoted: string) => `Nothing added for ${quoted}: it reads as no job to do.`;

/**
 * A new item from a typed thing. With the AI's reading, its checked title (`checkedTitle`,
 * docs/decisions/2026-12-08_one-path-into-your-list.md) and its checked date, else the date read
 * on the Mac; with no AI, or a title that fails the check, the words as typed, where the date
 * stays too. The event keeps the words as typed either way.
 */
async function typedNew(
  words: string,
  found: Found,
  now: Date
): Promise<Extract<Typed, { ok: true }> | { ok: false; held: string }> {
  const db = (await memory()).db;
  // The AI's due as it gave it; with no AI, none: a date is set with the picker.
  const due = found.by === 'ai' ? (found.due ?? null) : null;
  const title = found.by === 'ai' ? await checkedTitle(found.title) : null;
  const made = await remember(db, words, {
    due: due ?? undefined,
    typed: true,
    ...(title ? { title } : {})
  });
  if (!made.ok || made.already) return made;
  // Who has it and where the user stands, as the line says ("waiting on Kestrel for the price"):
  // written on the new item, inside its Undo.
  const st = await typedState(db, made.id, words, found, now, false);
  const stateUndo = st?.truth ? await holdUndo(db, new Map(), {}, [st.truth]) : null;
  const undo = joinUndo([made.undo, stateUndo].filter((h): h is string => !!h));
  const near = await nearItem(db, title ?? words, null, { not: made.id }).catch(() => null);
  return { ...made, undo, ...(near ? { same: near } : {}) };
}

/**
 * "Same as …? Join": two items made one at the user's press, with Undo (`mergeInto`). `keep` is
 * the item already on the list; `other`, the one just added, joins it.
 */
export async function joinItems(
  keep: string,
  other: string,
  now = new Date()
): Promise<string | null> {
  const db = (await memory()).db;
  const copy = await copyBefore(db, [
    { table: 'keepers', where: 'id = any($1::text[])', params: [[keep, other]] }
  ]);
  const truth = await mergeInto(db, keep, other, now);
  return holdUndo(db, copy, {}, [truth]);
}

/** One change the writer made, as the Add box's line says it after the title. */
const nowSaid = (said: string) =>
  said.startsWith('waiting on ')
    ? `now waits on ${said.slice('waiting on '.length)}`
    : said.startsWith('you ')
      ? said
      : said.startsWith('due ')
        ? `now ${said}`
        : said === 'no date'
          ? 'now has no date'
          : `is ${said}`;

/** A short title for Uuli's line. */
const shortTitle = (title: string) =>
  title.length > 60 ? `${excerpt(title, 59).trimEnd()}…` : title;

/**
 * Who has a typed item and where the user stands, as the line says after it ("that's mine now",
 * "I told her yes"): written as state through the one writer, never read as a rename. Null when
 * the line says neither.
 */
async function typedState(
  db: Db,
  id: string,
  text: string,
  found: Pick<Found, 'holder' | 'answer'>,
  now: Date,
  undo: boolean
): Promise<Applied | null> {
  const after: Partial<ItemState> = {
    ...(found.holder !== undefined ? { holder: found.holder } : {}),
    ...(found.answer && found.answer !== 'none' ? { answer: found.answer } : {})
  };
  if (!Object.keys(after).length) return null;
  return applyChange(
    db,
    { item: id, after, because: text },
    {
      who: 'you',
      how: 'you said so in Your list',
      now,
      line: typedLine(text, now).id,
      truth: { action: 'list-box' },
      undo
    }
  );
}

/**
 * Step 2 for a typed thing step 1 found an item for: closed, opened again, or changed (a move or
 * a rename through Change…'s own writer, who has it and where the user stands through the one
 * writer). Null when it is no change (a new thing), or the change changed nothing.
 */
async function typedChange(text: string, found: Found, now: Date): Promise<Typed | null> {
  if (!found.item || found.none) return null;
  const id = found.item;
  const db = (await memory()).db;
  const was = await listRow(id);
  const short = shortTitle(was?.title ?? 'the item');
  const closed = was?.status === 'done' || was?.status === 'dismissed' || was?.status === 'past';
  const closes = found.status === 'done' || found.status === 'dropped';
  // An item closed lately that the line says is not done: open again first, then any change the
  // line says to it, one Undo for both. Closing a closed item changes nothing.
  if (closed && closes)
    return { ok: true, id, undo: null, changed: `"${short}" is already closed.` };
  if (closed) {
    const opened = await answer(db, id, 'reopen');
    const rest = { ...found, status: undefined };
    const more = rest.holder !== undefined || !!rest.answer || rest.due !== undefined;
    if (!more || !opened)
      return opened ? { ok: true, id, undo: opened, changed: `Opened "${short}" again.` } : null;
    const then = await typedChange(text, rest, now);
    if (!then?.ok) return { ok: true, id, undo: opened, changed: `Opened "${short}" again.` };
    return {
      ...then,
      undo: joinUndo([opened, ...(then.undo ? [then.undo] : [])]),
      changed: `Opened "${short}" again. ${then.changed ?? ''}`.trim()
    };
  }
  if (closes) {
    const undo = await answer(db, id, found.status === 'done' ? 'done' : 'dismiss');
    return {
      ok: true,
      id,
      undo,
      changed:
        found.status === 'done' ? `Marked "${short}" done.` : `Took "${short}" off your list.`
    };
  }
  const due = found.by === 'ai' ? found.due : undefined;
  const base = await typedBase(text, { ...found, item: id }, due, was, short, now);
  const st = await typedState(db, id, text, found, now, true);
  if (!st?.changed.length || !st.undo) return base;
  const before = base?.ok ? base : null;
  return {
    ok: true,
    id,
    undo: joinUndo([...(before?.undo ? [before.undo] : []), st.undo]),
    changed: `${before?.changed ? `${before.changed} ` : ''}"${short}" ${st.said.map(nowSaid).join(', ')}.`
  };
}

/**
 * The part of a typed change that is not who has it or where the user stands: a move or a rename
 * through Change…'s own writer. A line that says who has it or who agreed and gives no date
 * changes nothing here, so a state is never written as a new title. Null when nothing changed.
 */
async function typedBase(
  text: string,
  found: Found & { item: string },
  due: Due | null | undefined,
  was: Awaited<ReturnType<typeof listRow>>,
  short: string,
  now: Date
): Promise<Typed | null> {
  const stated = found.holder !== undefined || !!found.answer;
  if (stated && !due) return null;
  // The AI's job title replaces a raw line (a message's words), never one the user set. A line that
  // also says who has it or where the user stands takes the AI's title for the job after it too,
  // so a new time never leaves the old one in the words.
  const retitle =
    found.by === 'ai' && was && !(await pinsOf(was)).title ? (found.title ?? null) : null;
  const r = await editKeeper(
    found.item,
    text,
    now,
    found.by === 'ai' ? { due, title: retitle } : undefined
  );
  if ('held' in r) return { ok: false, held: r.held };
  if (r.undo)
    return { ok: true, id: found.item, undo: r.undo, changed: `Changed "${short}". ${r.said}` };
  return null;
}

/**
 * A typed line that says several things: each in turn, a change to the item it is about or a new
 * item in its own words, one Undo for all. The line says each thing done, and each it could not
 * do with why, so nothing is dropped without a word.
 */
async function typedParts(finds: TypedFind[], now: Date): Promise<Typed> {
  const parts: TypedPart[] = [];
  const undos: string[] = [];
  for (const f of finds) {
    const quoted = `"${shortTitle(f.words)}"`;
    const changed = await typedChange(f.words, f, now).catch((e: unknown) => {
      console.error('uuli: a change typed in the Add box failed', e);
      return null;
    });
    if (changed?.ok) {
      if (changed.undo) undos.push(changed.undo);
      parts.push({ words: f.words, id: changed.id, said: changed.changed ?? '', done: true });
      continue;
    }
    if (changed && !changed.ok) {
      parts.push({
        words: f.words,
        id: null,
        said: `Kept out ${quoted}: ${HELD_SAID}`,
        done: false
      });
      continue;
    }
    if (f.none) {
      // What the AI read as nothing for the list: said, never added in its words.
      parts.push({ words: f.words, id: null, said: noneSaid(quoted), done: false });
      continue;
    }
    if (f.item) {
      // A change step 1 found that changed nothing: said, never added as a new item.
      const was = await listRow(f.item);
      parts.push({
        words: f.words,
        id: f.item,
        said: `Nothing changed on "${shortTitle(was?.title ?? 'the item')}" from ${quoted}.`,
        done: false
      });
      continue;
    }
    const made = await typedNew(f.words, f, now);
    if (!made.ok) {
      parts.push({
        words: f.words,
        id: null,
        said: `Kept out ${quoted}: ${HELD_SAID}`,
        done: false
      });
      continue;
    }
    if (made.undo) undos.push(made.undo);
    const title = (await listRow(made.id))?.title;
    const named = title ? `"${shortTitle(title)}"` : quoted;
    parts.push({
      words: f.words,
      id: made.id,
      said: made.already
        ? `${named} is already on your list.`
        : `Added ${named}.${made.same ? ` ${sameSaid(made.same.title)}` : ''}`,
      done: !made.already
    });
  }
  // A part's words that end a sentence end Uuli's line too: never `"Gary is fine.".`
  for (const x of parts) x.said = x.said.replace(/([.!?…])"\.(?=\s|$)/g, '$1"');
  const first = parts.find((x) => x.id) ?? parts[0];
  return {
    ok: true,
    id: first?.id ?? '',
    undo: joinUndo(undos),
    changed: parts.map((x) => x.said).join(' '),
    parts
  };
}

/** Why a part was not kept: the door held it. */
const HELD_SAID = 'it matches one of your rules or looks like a secret.';

/** A typed line as the one path reads it. */
const typedLine = (text: string, now: Date): ListLine => ({
  id: `box:${now.getTime()}`,
  text,
  at: now.toISOString(),
  fromMe: true,
  who: null,
  source: 'box'
});

/**
 * The user's AI's step 1 for a typed line, with sorting on: null when it is off, there is no AI,
 * or the call failed. The line is the user's own words; the items go as the finder always sends,
 * then the items closed lately, so a line can open one again. It may say the line says several
 * things, each with its own words (`parts`); those are read in the order the AI gave, each its
 * own change, two about one item applied in turn ("isn't done" then "waiting on Olivier").
 */
async function findTyped(text: string, now: Date): Promise<TypedFind[] | 'refused' | null> {
  if (!(await watchState()).aiSort) return null;
  const mem = await memory();
  const agent = (await mem.getSetting<AccessChoice>('access'))?.agent;
  if (!agent) return null;
  const msg: Msg = {
    id: `box:${now.getTime()}`,
    app: 'Your list',
    conversation: 'uuli:add-box',
    group: false,
    at: now.toISOString(),
    fromMe: true,
    text
  };
  const items = [...(await openItemsFor([{ text }], now)), ...(await closedItemsFor(now))];
  const r = await sortWithAgent(agent, [{ msg, before: [] }], {
    gate: await openGate('change'),
    now,
    items,
    parts: true
  });
  const s = r?.get(msg);
  if (!s) return null;
  if (s.refused) return 'refused';
  const said = [s, ...(s.also ?? [])];
  // Several things only when each has its own words; else the line is one thing, as before.
  const several = said.length > 1 && said.every((x) => x.part);
  const out: TypedFind[] = [];
  for (const x of several ? said : [s]) {
    const words = several ? x.part! : text;
    // Nothing for the list stays nothing, never a new item in its words; a new thing has no item.
    const none = !x.keep;
    out.push({
      item: none ? null : (x.item ?? null),
      ...(none ? { none: true as const } : {}),
      ...(x.status ? { status: x.status } : {}),
      // Entries whose words the line does not hold make it one thing: the first one's title is
      // only part of it, so the words stand as typed.
      title: several || said.length === 1 ? (x.title ?? null) : null,
      due: x.due ?? undefined,
      kind: x.kind,
      ...(x.holder ? { holder: x.holder } : {}),
      ...(x.answer ? { answer: x.answer } : {}),
      by: 'ai',
      words
    });
  }
  return out;
}

/**
 * Two items are one thing (`merge` of a whole item): `other` joins `keep`. Its evidence and the
 * user's yes go to `keep`, which takes the later date of the two unless the user pinned its own,
 * and `other` leaves the list, saying which item it is now. The truth layer hears it as the
 * user's word: `other` dismissed. Returns that change, for Undo, or null.
 */
export async function mergeInto(
  db: Db,
  keep: string,
  other: string,
  now = new Date(),
  /**
   * `keepDue`: `keep` keeps its own date unless it has none (a chat's merge, the first id stays).
   * `claims: false`: the caller keeps the user's word for the whole join in one change.
   */
  opts: { keepDue?: boolean; claims?: false } = {}
): Promise<number | null> {
  if (keep === other) return null;
  const r = await db.query<Keeper>(`select * from keepers where id = any($1) and ${OPEN}`, [
    [keep, other]
  ]);
  const k = r.rows.find((x) => x.id === keep);
  const o = r.rows.find((x) => x.id === other);
  if (!k || !o) return null;
  const at = now.toISOString();
  // A title the user set is never lost to a join: the kept item takes the other's title when only
  // the other's is theirs.
  const [kPins, oPins] = await Promise.all([pinsOf(k), pinsOf(o)]);
  const title = oPins.title && !kPins.title ? o.title : null;
  const kd = dueFrom(k.due, k.due_day);
  const od = dueFrom(o.due, o.due_day);
  // The later word on when wins: the other's date when it was heard after this one's.
  const due = !kd
    ? od
    : !opts.keepDue && od && new Date(o.found) > new Date(k.found) && !(await pinsOf(k)).due
      ? od
      : kd;
  await db.query(
    `update keepers set committed = committed or $2, due = $3::timestamptz, due_day = $4::date,
       evidence = (select coalesce(jsonb_agg(distinct e), '[]'::jsonb) from (
         select jsonb_array_elements(evidence) e from keepers where id = any($5::text[])) x),
       title = coalesce($7, title),
       title_by = case when $7::text is null then title_by else 'you' end,
       sorter = case when $7::text is null then sorter else 'you' end,
       history = history || $6::jsonb where id = $1`,
    [
      keep,
      o.committed,
      due && 'at' in due ? due.at : null,
      due && 'day' in due ? due.day : null,
      [keep, other],
      JSON.stringify([
        { at, change: `You said "${excerpt(o.title, 120)}" is the same thing: one item now` },
        ...(title ? [{ at, change: `Now: ${excerpt(title, 200)} (your words)` }] : [])
      ]),
      title
    ]
  );
  await db.query(
    `update keepers set status = 'dismissed', reason = 'cleared', ask_again = false, ai_change = null,
       rests_on = null, history = history || $2::jsonb where id = $1`,
    [
      other,
      JSON.stringify([
        { at, change: `The same thing as "${excerpt(title ?? k.title, 120)}": one item now` }
      ])
    ]
  );
  if (opts.claims === false) return null;
  return truthApply('list-merge', [
    {
      op: 'add',
      claim: {
        subject: `item:${other}`,
        slot: 'item.status',
        value: { status: 'dismissed' },
        text: 'You said it is the same thing as another item.',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ])
    .then((done) => done.change)
    .catch((e: unknown) => {
      console.error('uuli: could not keep a merge as a claim', e);
      return null;
    });
}
