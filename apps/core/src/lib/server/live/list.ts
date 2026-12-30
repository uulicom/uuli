// A chat's list tools on `/mcp/local`: list_items, change_item, add_item and merge_items. The AI
// reads the user's list with ids and changes an item by its id, as the file tools change a file.
// change_item gives the item's state after what the user said, only the fields that change, never a
// verb, and the list's one writer makes it (`applyChange` in `watch/item-state.ts`): the row, the
// user's word on the item through the truth layer, a small card under the user's line with Undo,
// and a line back to the AI saying exactly what changed and where the item now sits. Every change asks the consent gate first (`consent.ts`): it acts when the
// user's own words this turn hold the call's `because`, and is otherwise offered as a card under
// their line ("Also move it on your list to Fri 10 AM?"), never dropped. The gate reads no wording.
// docs/decisions/2026-12-07_chat-edits-the-list.md,
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md,
// docs/decisions/2026-12-09_your-list-item-has-one-state.md
import { randomUUID } from 'node:crypto';
import {
  DAY_MS,
  dayOf,
  dueDay,
  dueFrom,
  inZone,
  isDay,
  readDue,
  type Day,
  type Due,
  type ItemAnswer,
  type ItemState,
  type ItemStatus,
  type SlotValues
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import { judge } from '../core/door.ts';
import type { Gate } from '../gate/index.ts';
import { CHAT_APP } from '../you-told.ts';
import { careDone, isCareId } from './care-done.ts';
import { itemLineNow } from '../recall/sheet-lines.ts';
import { apply, type NewClaim, type TruthOp } from '../truth/apply.ts';
import { listRow } from '../truth/list.ts';
import { keepersContext, SLOT, type TheirWords } from '../watch/context.ts';
import { remember, sayDay } from '../watch/keepers.ts';
import { waiterOf } from '../watch/waiting.ts';
import {
  applyChange,
  colsOf,
  putBack,
  sectionOfRow,
  type Applied,
  type ChangeBy,
  type ItemCols,
  type ItemRows
} from '../watch/item-state.ts';
import { mergeInto } from '../watch/path.ts';
import { followOnCalendar, linkEvent, pairItem } from '../truth/linked-event.ts';
import { YOU } from '../you.ts';
import { ownWords, type OwnWords } from '../chat/own-words.ts';
import { chatConsent, typedOf, whyWaiting, type ToolCall } from './consent.ts';
import type { ConsentVerdict } from '@uuli/contract';
import { waitingFor, type LiveLine, type LiveRead } from './lines.ts';
import type { RuleTurn } from './rules.ts';

/** Kept here too: the list tools' tests read it from this file. */
export { inZone };

/** The list tools, each its own way out with its own line in What left this Mac. */
export const LIST_TOOL_NAMES = ['list_items', 'change_item', 'add_item', 'merge_items'] as const;
export type ListToolName = (typeof LIST_TOOL_NAMES)[number];

/**
 * The tools of cards kept before the list had one change tool: their cards still show and their
 * Undo still restores (`ItemCols`), and an offer waiting on one is made as the change it says.
 */
const OLD_CARD_TOOLS = ['take_item', 'close_item', 'move_item', 'rename_item', 'set_agreement'];

/** What a change tool did, for the chat check and the card. */
export interface ListDone {
  tool: Exclude<ListToolName, 'list_items'>;
  /** The items it changed or made. */
  ids: string[];
  /** The card's words under the user's line. */
  card: string;
}

/** A chat turn's list: the chat, the user's line its cards go under, and what they said. */
export interface ListTurn extends RuleTurn {
  chat: string | null;
  /** The user's line this turn answers; each change's card goes under it with Undo. */
  line: string | null;
  /** The user's own words this turn: only they may change the list. */
  own: OwnWords;
  /** What the change tools did this turn, in order. */
  done: ListDone[];
  /** A press on an offer card under the user's line: the press is their yes (`runOffer`). */
  pressed?: true;
  /** The words the change now running rests on, as the gate found them (`gateOf`): on its card. */
  because?: string;
}

export type { ItemCols, ItemRows };
export { putBack };

/** A card on the user's line, as `noted` keeps it: the change's Undo. */
export interface ListCard {
  id: string;
  text: string;
  fresh: false;
  cares: [];
  /** The list tool that made it (or an older one): the line shows it as a card, not as "Noted". */
  tool: ListDone['tool'] | (typeof OLD_CARD_TOOLS)[number];
  rows?: ItemRows[];
  added?: { id: string; title: string }[];
  truth?: number;
  /**
   * "Move this too?": a move Uuli offers after a Yes moved an event, for an item that may be about
   * it. It waits with Move and Not now; Move makes it with its own card and Undo (`moveToo`).
   */
  waiting?: true;
  follow?: { item: string; due: Due; event: string };
  /**
   * A change the consent gate offered rather than made (`offered`): the call to make on the
   * card's button, which is `act` ("Move", "Join", "Do it"). Not now leaves it.
   */
  offer?: OfferedCall | OldOffer;
  /** The button's word on an offer card. */
  act?: string;
  /** The user's own words the change rests on, as found in what they typed: shown on its card. */
  because?: string;
}

/** The fields change_item takes, as the AI gives them: the state after, only what changes. */
export interface AfterArgs {
  holder?: string;
  answer?: ItemAnswer;
  status?: ItemStatus;
  /** A day "2026-12-10", a day and time "2026-12-10T11:30", or "none". */
  due?: string;
  /** The zone a time was said in, when it was not the Mac's. */
  zone?: string;
  title?: string;
  /**
   * The due is one the AI worked out ("48 hours before the pickup"), not one the user said. It is
   * only ever offered: a card under their line and a line on the item, for an item with no date.
   */
  worked_out?: boolean;
}

/** A list tool's call kept on an offer card, to make when the user presses its button. */
export type OfferedCall =
  | { tool: 'change_item'; id: string; after: AfterArgs }
  | { tool: 'add_item'; args: AddArgs }
  | { tool: 'merge_items'; ids: string[] };

/** An offer kept by an older Uuli, with one of the tools change_item replaced. */
type OldOffer =
  | { tool: 'take_item'; id: string; due?: string; zone?: string }
  | {
      tool: 'close_item';
      id: string;
      how: 'done' | 'dropped' | 'someone else did it';
      who?: string;
    }
  | { tool: 'move_item'; id: string; due: string; zone?: string }
  | { tool: 'rename_item'; id: string; title: string }
  | {
      tool: 'set_agreement';
      id: string;
      state: 'asked' | 'maybe' | 'yes' | 'no' | 'you offered' | 'waiting on them' | 'yours again';
      who?: string;
    };

/** An older offer as the change it says. */
function asChange(o: OfferedCall | OldOffer): OfferedCall {
  switch (o.tool) {
    case 'take_item':
      return {
        tool: 'change_item',
        id: o.id,
        after: {
          holder: 'you',
          answer: 'yes',
          ...(o.due ? { due: o.due } : {}),
          ...(o.zone ? { zone: o.zone } : {})
        }
      };
    case 'close_item':
      return {
        tool: 'change_item',
        id: o.id,
        after:
          o.how === 'someone else did it'
            ? { holder: o.who?.trim() || 'them' }
            : { status: o.how === 'done' ? 'done' : 'dropped' }
      };
    case 'move_item':
      return {
        tool: 'change_item',
        id: o.id,
        after: { due: o.due, ...(o.zone ? { zone: o.zone } : {}) }
      };
    case 'rename_item':
      return { tool: 'change_item', id: o.id, after: { title: o.title } };
    case 'set_agreement':
      return {
        tool: 'change_item',
        id: o.id,
        after:
          o.state === 'waiting on them'
            ? { holder: o.who?.trim() || 'them' }
            : o.state === 'yours again'
              ? { holder: 'you' }
              : { answer: o.state === 'you offered' ? 'offered' : o.state }
      };
    default:
      return o;
  }
}

/** add_item's arguments. */
export interface AddArgs {
  title: string;
  due?: string;
  zone?: string;
  who?: string;
  from?: string;
  waiting_on?: string;
  /** "At the top": with no due of its own it is for today, in Now. */
  top?: boolean;
  /** The id of an open item, from list_items, the AI thinks is the same job: Uuli asks to join. */
  same_as?: string;
}

/** The most items `list_items` gives. */
const ITEMS_MAX = 40;

/** The id as the AI may give it: `item:<id>` or the bare id. */
const bareId = (id: string) => id.trim().replace(/^item:/, '');

/**
 * The consent gate for one list change from a chat (`consent.ts`): null when it acts, with the
 * words it rests on in `t.because` for its card; else the tool's answer. An offer waits on a card
 * under the user's line with the button `act`, made by `runOffer` when they press it; a refusal says
 * why. A press on that card is the user's yes and acts at once.
 */
async function gateOf(
  t: ListTurn,
  call: ToolCall,
  offer: OfferedCall,
  ask: () => Promise<{ text: string; act: string }>
): Promise<LiveRead | null> {
  t.because = undefined;
  if (t.pressed) return null;
  const verdict = chatConsent(call.turn, typedOf(t.own.text), {
    kind: 'list',
    tool: offer.tool,
    undoable: true,
    ...(call.because !== undefined ? { because: call.because } : {}),
    ...(call.said ? { said: call.said } : {})
  });
  if (verdict.act === 'act') {
    t.because = verdict.because;
    return null;
  }
  if (verdict.act === 'refuse' || !t.line)
    return nothing(`Nothing changed: ${whyWaiting(verdict)}`);
  const card = await ask();
  const text = draftFirst(verdict, card.text);
  await offerCard(t, offer, text, card.act);
  return waitingFor(
    // The card's own words stay on the user's screen: a title a rule holds from the AI never
    // goes back to it in this note.
    `Not changed yet: ${whyWaiting(verdict)} Uuli shows it on a card under their message with ${card.act} and Not now. Say so plainly; never say it changed.`
  );
}

/** An offer beside a draft says it is besides the draft: "Also move it on your list to …?". */
const draftFirst = (v: ConsentVerdict, text: string) =>
  v.reason === 'in-a-draft' ? `Also ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;

/** An offer card under the user's line: one per change asked, made on its button (`runOffer`). */
async function offerCard(
  t: ListTurn,
  offer: OfferedCall,
  text: string,
  act: string
): Promise<void> {
  const db = (await memory()).db;
  const r = await db.query<{ noted: ListCard[] | null }>(
    `select noted from chat_messages where id = $1 and role = 'you'`,
    [t.line]
  );
  // Stored as jsonb, which orders keys its own way: compared with keys sorted.
  const same = canon(offer);
  if ((r.rows[0]?.noted ?? []).some((n) => n.waiting && n.offer && canon(n.offer) === same)) return;
  const card: ListCard = {
    id: `list:${randomUUID()}`,
    text,
    fresh: false,
    cares: [],
    tool: offer.tool,
    waiting: true,
    offer,
    act
  };
  await db.query(
    `update chat_messages set noted = coalesce(noted, '[]'::jsonb) || $2::jsonb
     where id = $1 and role = 'you'`,
    [t.line, JSON.stringify([card])]
  );
  if (t.chat) (await import('../chats.ts')).cardChanged(t.chat);
}

/** A value as text with every object's keys sorted, so two equal calls read the same. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x
  );

/** An item's title for an offer card, or its id when it is gone. */
async function titleFor(id: string): Promise<string> {
  return quoted((await colsOf([id])).get(id)?.title ?? `item ${id}`);
}

/** How long after an item closed a change may open it again, with Undo. */
const REOPEN_DAYS = 14;

/** Whether an item was done or taken off within `REOPEN_DAYS`, by its newest history line. */
async function closedLately(id: string, now: Date): Promise<boolean> {
  const r = await (
    await memory()
  ).db.query<{ status: string; last: string | null }>(
    `select status, history->-1->>'at' as last from keepers where id = $1`,
    [id]
  );
  const k = r.rows[0];
  if (!k || (k.status !== 'done' && k.status !== 'dismissed')) return false;
  const at = k.last ? Date.parse(k.last) : NaN;
  return Number.isFinite(at) && now.getTime() - at <= REOPEN_DAYS * DAY_MS;
}

/** Why one of these items cannot change, in Uuli's words for the AI; null when all can. */
async function openOrWhy(id: string, now: Date): Promise<string | null> {
  const k = await listRow(id, { now });
  if (!k) return `No item on the list has the id ${id}. Call list_items for the ids.`;
  if (k.status === 'open' || k.status === 'maybe-changed') return null;
  return `Item ${id} is not open on the list any more, so nothing changed.`;
}

/** A due the AI gave: a day, a local time, or a time in the zone a message named. */
export function readToolDue(
  when: string,
  zone?: string | null
): { due: Due | null } | { why: string } {
  const t = when.trim();
  const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})$/.exec(t);
  if (zone && local) {
    const at = inZone(local[1] as Day, Number(local[2]), Number(local[3]), zone);
    if (!at)
      return { why: `Uuli does not know the time zone "${zone}". Use one like Europe/London.` };
    return { due: { at: at.toISOString() } };
  }
  const read = readDue(t.replace(' ', 'T'));
  if (!read)
    return {
      why: `Uuli could not read "${when}" as a date. Use 2026-12-10 for a day, 2026-12-10T10:20 for a time, or none.`
    };
  return { due: read === 'none' ? null : read };
}

/** An item's words as the AI reads them: fenced as whoever wrote them, never inline. */
function titleOf(k: { title: string; who: string | null; title_by: string }): TheirWords {
  if (k.title_by === 'you') return { who: null, words: k.title, quoted: false, yours: true };
  return { who: k.title_by === 'them' ? k.who : null, words: k.title, quoted: false };
}

/** A due in words for a line or a card: "Thu 10 Dec, 10:20 AM", or "no date". */
const dueSaid = (due: Due | null, now: Date) => (due ? sayDay(due, now) : 'no date');

/** One line back to the AI for an item a tool changed: its id, its title fenced, what changed. */
function changedLine(
  id: string,
  k: { title: string; who: string | null; title_by: string },
  what: string
): LiveLine {
  return {
    cite: `list:${id}`,
    text: `Item ${id} (${SLOT}): ${what}`,
    whole: `Item ${id} (${k.title}): ${what}`,
    theirs: [titleOf(k)],
    refs: [`item:${id}`],
    label: 'Tasks'
  };
}

/** A card's words: an item's title in quotes, cut short. */
const quoted = (t: string) => `"${t.length > 70 ? `${t.slice(0, 69).trimEnd()}…` : t}"`;

/** The user's word on an item's slot, as the truth layer keeps it, from a chat's list tool. */
function said<S extends 'item.status' | 'item.due' | 'item.owner' | 'item.summary'>(
  id: string,
  tool: ListToolName,
  slot: S,
  value: SlotValues[S],
  text: string
): TruthOp {
  return {
    op: 'add',
    claim: {
      subject: `item:${id}`,
      slot,
      value: value as NewClaim['value'],
      text,
      source: 'you',
      force: 'settles',
      bound: 'exact',
      receipts: [{ source: 'chat', detail: tool }]
    }
  };
}

/** The truth layer's change for a tool's claims, or null when it could not be kept. */
async function truthOf(action: string, ops: TruthOp[], now: Date): Promise<number | null> {
  if (!ops.length) return null;
  return apply(action, ops, { now })
    .then((done) => done.change)
    .catch((e: unknown) => {
      console.error(`uuli: could not keep what ${action} changed as a claim`, e);
      return null;
    });
}

/** Puts a change's card under the user's line, with its Undo, and notes it for the turn. */
async function keepCard(
  t: ListTurn,
  done: ListDone,
  card: Omit<ListCard, 'id' | 'fresh' | 'cares' | 'tool' | 'text'>
): Promise<void> {
  t.done.push(done);
  if (!t.line) return;
  const kept: ListCard = {
    id: `list:${randomUUID()}`,
    text: done.card,
    fresh: false,
    cares: [],
    tool: done.tool,
    ...(t.because ? { because: t.because } : {}),
    ...card
  };
  await (
    await memory()
  ).db.query(
    `update chat_messages set noted = coalesce(noted, '[]'::jsonb) || $2::jsonb
     where id = $1 and role = 'you'`,
    [t.line, JSON.stringify([kept])]
  );
  if (t.chat) (await import('../chats.ts')).cardChanged(t.chat);
}

/** A tool's answer that changed nothing: Uuli's own words, so the step is not counted as done. */
const nothing = (note: string): LiveRead => ({ heading: '', lines: [], notes: [note] });

/** The state change a chat made, through the one writer, as the user's word with a card. */
const CHAT: Omit<ChangeBy, 'now'> = {
  who: 'you',
  how: 'in a chat',
  truth: { action: 'chat-change-item', receipt: { source: 'chat', detail: 'change_item' } },
  // The card's own Undo puts the rows back (`putBack`), as old cards do.
  undo: false
};

/** The words for one changed item on its card, from what the writer did. */
function cardWords(a: Applied, now: Date): string {
  const q = quoted(a.after.title);
  const due = dueOfCols(a.after);
  if (a.changed.length === 1) {
    const [f] = a.changed;
    if (f === 'status')
      return a.after.status === 'done'
        ? `Done: ${q}`
        : a.after.status === 'dismissed'
          ? `Off your list: ${q}`
          : `Open again: ${q}`;
    if (f === 'due') return due ? `Moved ${q} to ${dueSaid(due, now)}` : `No date on ${q} now`;
    if (f === 'title') return `Renamed on your list: ${q}`;
    if (f === 'holder')
      return a.after.waiting_on === null || a.after.waiting_on === undefined
        ? `Yours again: ${q}`
        : `Waiting on ${a.after.waiting_on || 'them'}: ${q}`;
  }
  const said = a.said.join(', ');
  return `${q}: ${said}`;
}

/** What a change would do, in words for its offer card, and the card's button. */
function offerWords(
  title: string,
  after: Partial<ItemState>,
  now: Date
): { text: string; act: string } {
  const q = quoted(title);
  const keys = Object.keys(after) as (keyof ItemState)[];
  if (keys.length === 2 && after.holder === 'you' && after.answer === 'yes')
    return { text: `Take ${q} on, yours to do?`, act: 'Take on' };
  if (keys.length === 1) {
    if (after.status === 'done') return { text: `Mark ${q} done?`, act: 'Done' };
    if (after.status === 'dropped') return { text: `Take ${q} off your list?`, act: 'Take off' };
    if (after.status === 'open') return { text: `Open ${q} again?`, act: 'Open' };
    if (after.due !== undefined)
      return {
        text: after.due
          ? `Move ${q} on your list to ${dueSaid(after.due, now)}?`
          : `Take the date off ${q}?`,
        act: 'Move'
      };
    if (after.title !== undefined)
      return { text: `Rename ${q} to ${quoted(after.title)}?`, act: 'Rename' };
  }
  const parts = [
    ...(after.status ? [STATUS_SAID[after.status]] : []),
    ...(after.holder !== undefined
      ? [after.holder === 'you' ? 'yours to do' : `waiting on ${after.holder}`]
      : []),
    ...(after.answer && after.answer !== 'none' ? [ANSWER_SAID[after.answer]] : []),
    ...(after.due !== undefined ? [after.due ? `due ${dueSaid(after.due, now)}` : 'no date'] : []),
    ...(after.title !== undefined ? [`called ${quoted(after.title)}`] : [])
  ];
  return { text: `Change ${q}: ${parts.join(', ')}?`, act: 'Do it' };
}

const STATUS_SAID: Record<ItemStatus, string> = {
  open: 'open again',
  done: 'done',
  dropped: 'off your list'
};
const ANSWER_SAID: Record<Exclude<ItemAnswer, 'none'>, string> = {
  asked: 'not a yes yet',
  maybe: 'a maybe',
  yes: 'a yes from you',
  no: 'a no from you',
  offered: 'offered by you'
};

/** One item's change through the one writer, with its card and its line back to the AI. */
async function changeAndCard(
  t: ListTurn,
  id: string,
  after: Partial<ItemState>,
  now: Date,
  by: Partial<ChangeBy> = {},
  /** The card's own words, when the caller says it better ("with its event"). */
  words?: (a: Applied) => string
): Promise<{ read: LiveRead; applied: Applied | null }> {
  const db = (await memory()).db;
  const applied = await applyChange(
    db,
    { item: id, after, because: t.because ?? '' },
    { ...CHAT, ...by, now }
  );
  if (!applied || !applied.changed.length) {
    const why = applied?.held.length
      ? 'a rule in Settings keeps those words out of Uuli.'
      : applied?.kept.length
        ? 'the user set that themselves.'
        : `item ${id} already stands that way.`;
    return { read: nothing(`Nothing changed: ${why}`), applied };
  }
  const card = words?.(applied) ?? cardWords(applied, now);
  await keepCard(
    t,
    { tool: 'change_item', ids: [id], card },
    {
      rows: [{ id, title: applied.before.title, before: applied.before, after: applied.after }],
      ...(applied.truth ? { truth: applied.truth } : {})
    }
  );
  const k = await listRow(id, { now });
  const where = k ? sectionOfRow(k) : null;
  // The date as it stands is always said, so an answer never gives a day the item does not have.
  const has = dueOfCols(applied.after);
  const when = applied.changed.includes('due')
    ? ''
    : `; ${has ? `due ${dueSaid(has, now)}` : 'no date'}`;
  return {
    read: {
      heading: 'What changed on their list',
      lines: [
        changedLine(
          id,
          applied.after,
          `now ${applied.said.join(', ')}${when}${where ? `; under ${where} on their list` : ''}.`
        )
      ],
      notes: applied.held.includes('holder')
        ? ['A rule in Settings keeps that name out of Uuli, so who has it did not change.']
        : []
    },
    applied
  };
}

/**
 * list_items: the open list with ids, in the list's own order, through the tool's gate, at most
 * `ITEMS_MAX`. The AI reads the whole list and picks by id: no words of its own narrow it. The
 * first argument is the old `filter`, read by nothing, until the tool stops passing it.
 */
export async function listItems(_filter: unknown, gate: Gate, now: Date): Promise<LiveRead> {
  const { rows } = await keepersContext(gate, true, now);
  const items = rows.filter((r) => r.id);
  const shown = items.slice(0, ITEMS_MAX);
  const notes = [
    ...(!items.length ? ['Their list has nothing open.'] : []),
    ...(items.length > ITEMS_MAX
      ? [`The first ${ITEMS_MAX} of ${items.length} open items, in the list's order.`]
      : [])
  ];
  return {
    heading: 'Their list, with ids (each item says its section, who asked and who agreed)',
    lines: shown.map((r) => ({
      cite: `list:${r.id}`,
      text: `id ${r.id} [${r.section ?? 'Open'}; ${r.under ?? 'Open'}] ${r.text}`,
      ...(r.theirs ? { theirs: r.theirs } : {}),
      ...(r.refs ? { refs: r.refs } : {}),
      ...(r.mine ? { mine: r.mine } : {}),
      label: 'Tasks'
    })),
    notes
  };
}

/**
 * change_item: the state of one item after what the user said, only the fields that change. Any
 * mix is one change with one card and one Undo: "that's mine now, Friday" is holder you and a due.
 * A closed item opens again when the change says so, or says who has it or where the user stands,
 * within `REOPEN_DAYS`. Through the consent gate like every change. A due the AI worked out
 * (`worked_out`) is never made: it is offered (`offerWorkedOut`). With the tool's `gate`, the answer
 * ends with the item's line as it stands now, their newest words fenced (`itemLineNow`), so a
 * change that goes against what the other side last said is seen in the same turn.
 */
export async function changeItem(
  t: ListTurn,
  rawId: string,
  args: AfterArgs,
  now: Date,
  call: ToolCall = {},
  gate?: Gate
): Promise<LiveRead> {
  // A care they did, by the id on its line under What matters to them (decision 8).
  if (isCareId(rawId.trim())) return careDone(t, rawId.trim(), args.status, call, now);
  const id = bareId(rawId);
  const k = await listRow(id, { now });
  if (!k) return nothing(`No item on the list has the id ${id}. Call list_items for the ids.`);
  if (args.worked_out && !t.pressed) return offerWorkedOut(t, k, args, now, call.because);
  const after: Partial<ItemState> = {};
  const holder = args.holder?.trim();
  // The holder is typed: "you", "them" (whoever the item is with), or a person's name.
  if (holder) after.holder = holder === 'them' && k.who ? k.who : holder;
  if (args.answer) after.answer = args.answer;
  if (args.status) after.status = args.status;
  if (args.due !== undefined && args.due.trim()) {
    const read = readToolDue(args.due, args.zone);
    if ('why' in read) return nothing(read.why);
    after.due = read.due;
  }
  // The title is the job as the AI gave it.
  if (args.title?.trim()) after.title = args.title.trim();
  if (!Object.keys(after).length)
    return nothing('Nothing changed: say at least one field of after that changes.');
  const open = k.status === 'open' || k.status === 'maybe-changed';
  if (!open) {
    const opens =
      after.status === 'open' ||
      (after.status === undefined && (after.holder !== undefined || after.answer !== undefined));
    if (!opens)
      return nothing(
        `Item ${id} is not open on the list any more, so nothing changed. To open it again, give status "open".`
      );
    if (!(await closedLately(id, now)))
      return nothing(
        `Item ${id} closed over ${REOPEN_DAYS} days ago, so nothing changed. Add it again with add_item.`
      );
    after.status = 'open';
  }
  // A name the AI gives is the user's word, through the door as anything they type.
  if (after.holder && after.holder !== 'you') {
    const on = waiterOf(after.holder);
    if (on && on !== 'them' && (await judge(YOU, { title: on })).action === 'drop')
      return nothing('Nothing changed: a rule in Settings keeps that name out of Uuli.');
  }
  if (after.title && (await judge(YOU, { title: after.title })).action === 'drop')
    return nothing('Nothing changed: a rule in Settings keeps those words out of Uuli.');
  const held = await gateOf(t, call, { tool: 'change_item', id, after: args }, async () =>
    offerWords(k.title, after, now)
  );
  if (held) return held;
  const changed = await changeAndCard(t, id, after, now);
  const read = await withLineNow(changed.read, id, gate, now);
  const { applied } = changed;
  // Every change pairs the item with the event it now is, by the one matcher, so "Add to Calendar"
  // and "Your calendar still says" read the link at once, not after the next message (Ray, eval 16).
  if (applied?.changed.length)
    await pairItem(id, now).catch((e: unknown) =>
      console.error('uuli: could not pair a changed item with its event', e)
    );
  if (!applied?.changed.includes('due') || !after.due) return read;
  // Its calendar event follows, or the answer says it did not and why
  // (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md).
  const followed = await followOnCalendar(id, { chat: t.chat, line: t.line }, now).catch(
    (e: unknown) => {
      console.error('uuli: could not move the calendar event of a moved item', e);
      return null;
    }
  );
  if (!followed) return read;
  return {
    ...read,
    notes: [
      ...read.notes,
      followed.moved
        ? `Its calendar event moved with it (${followed.card}); Uuli shows that under their message with Undo.`
        : `Its calendar event did not move and is still ${sayDay(followed.allDay ? { day: followed.at as Day } : { at: followed.at }, now)}: ${followed.why}. Tell the user plainly.`
    ]
  };
}

/**
 * The answer to a change that was made, with the item's line as it stands now after it, read fresh
 * by id through the tool's gate. Unchanged when nothing changed, with no gate, or when the rules
 * hold the line.
 */
async function withLineNow(
  read: LiveRead,
  id: string,
  gate: Gate | undefined,
  now: Date
): Promise<LiveRead> {
  if (!gate || !read.lines.length) return read;
  const line = await itemLineNow(id, gate, now).catch((e: unknown) => {
    console.error('uuli: could not read a changed item as it stands', e);
    return null;
  });
  if (!line) return read;
  const lead = 'As it stands now: ';
  return {
    ...read,
    lines: [
      ...read.lines,
      {
        cite: `list:${id}`,
        text: `${lead}${line.text}`,
        whole: `${lead}${line.whole}`,
        ...(line.theirs ? { theirs: line.theirs } : {}),
        refs: line.refs ?? [`item:${id}`],
        label: 'Tasks'
      }
    ]
  };
}

/** The longest reason kept on a worked-out due's card and its line on the item. */
const WHY_MAX = 160;

/**
 * A due the AI worked out (Shape L): never made by the AI, whatever `because` says. It waits on a
 * card under the user's line ("Set it", "Not now") and as a line on the item, whose picker offers
 * it first (`workedOutDue` in `lib/keepers/types.ts`). Only for an open item with no date; the
 * press makes it as any change, with its own card and Undo (`runOffer`).
 * docs/decisions/2026-12-09_a-due-uuli-works-out-is-offered.md
 */
async function offerWorkedOut(
  t: ListTurn,
  k: { id: string; title: string; status: string; due: string | null; due_day: string | null },
  args: AfterArgs,
  now: Date,
  because: string | undefined
): Promise<LiveRead> {
  const { holder, answer, status, title } = args;
  if (holder !== undefined || answer !== undefined || status !== undefined || title !== undefined)
    return nothing(
      'Nothing changed: send a due you worked out in a change_item call of its own, with only due.'
    );
  if (k.status !== 'open' && k.status !== 'maybe-changed')
    return nothing(`Item ${k.id} is not open on the list any more, so nothing changed.`);
  const has = dueFrom(k.due, k.due_day && isDay(k.due_day) ? k.due_day : null);
  if (has)
    return nothing(
      `Nothing changed: item ${k.id} already has a date, ${dueSaid(has, now)}. A due you worked out is offered only for an item with none. If the user asked for this date, call change_item again without worked_out.`
    );
  if (!args.due?.trim()) return nothing('Nothing changed: give the due you worked out.');
  const read = readToolDue(args.due, args.zone);
  if ('why' in read) return nothing(read.why);
  if (!read.due) return nothing('Nothing changed: give the due you worked out, not "none".');
  if (!t.line) return nothing('Nothing changed: there is no message of theirs to offer it under.');
  const due = read.due;
  // The reason is the AI's, shown on the user's own screen: through the door like anything kept.
  const said = (because ?? '').replace(/\s+/g, ' ').trim().slice(0, WHY_MAX);
  const why = said && (await judge(YOU, { title: said })).action !== 'drop' ? said : '';
  const when = dueSaid(due, now);
  const text = `${quoted(k.title)} due ${when}?${why ? ` ${why}` : ''}`;
  await offerCard(
    t,
    {
      tool: 'change_item',
      id: k.id,
      after: { due: args.due.trim(), ...(args.zone ? { zone: args.zone } : {}) }
    },
    text,
    'Set it'
  );
  // On the item too: its picker offers it first, until it has a date.
  const line: WorkedLine = {
    at: now.toISOString(),
    change: `Uuli worked out a due: ${when}${why ? ` (${why})` : ''}`,
    worked: { due, ...(why ? { why } : {}) }
  };
  await (
    await memory()
  ).db.query(`update keepers set history = history || $2::jsonb where id = $1`, [
    k.id,
    JSON.stringify([line])
  ]);
  return waitingFor(
    `Not changed: a due you worked out is only offered. Uuli shows it on a card under their message with Set it and Not now, and on the item. Say the date you worked out and that it waits for their Set it; never say it is set.`
  );
}

/** The item's history line for a worked-out due: `KeeperView.history`'s `worked`. */
interface WorkedLine {
  at: string;
  change: string;
  worked: { due: Due; why?: string };
}

/**
 * The user's yes to Uuli's own question about one item ("Is that done now?" "Yes, it's done"):
 * it closes as done, with the same card and Undo as any change. The caller found the item and
 * the yes on the Mac (`chat/answer-closes.ts`); a draft asked for in the same line does not stop
 * it, since the yes is said to Uuli, not written for someone.
 * docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md
 */
export async function closeAnswered(t: ListTurn, id: string, now: Date): Promise<boolean> {
  if (await openOrWhy(id, now)) return false;
  const { applied } = await changeAndCard(t, id, { status: 'done' }, now, {
    lines: { status: 'You said it is done, answering Uuli in a chat' }
  });
  return !!applied?.changed.length;
}

/** An event a chat changed, as the list follows it. */
export interface EventChanged {
  /** The calendar's own id for the event (`eventRefOf`). */
  ref: string;
  title: string;
  /** When it stood before the change. */
  was: Due;
  /** When it stands now; null when it was taken off the calendar. */
  to: Due | null;
}

/**
 * A linked item's due once its event moved: the event's new time, or its new day for an item kept
 * as a day. Never the item's own due shifted by how far the event went: an item already on the new
 * day (the user said "the tea is the 19th" first) would land a week on (a blind run, 8 Dec).
 */
function dueAfter(due: Due, to: Due): Due {
  return 'at' in due && 'at' in to ? { at: to.at } : { day: dueDay(to) };
}

/** Two dues are the same: one instant, or one day. */
const sameDue = (a: Due, b: Due) =>
  'at' in a && 'at' in b ? Date.parse(a.at) === Date.parse(b.at) : dueDay(a) === dueDay(b);

/**
 * After a chat moved or removed an event at the user's word, the list items it is about follow
 * (docs/decisions/2026-12-08_a-change-reaches-the-item-and-its-event.md). An item linked to the
 * event (`event_ref`) moves with it at once, with its own card and Undo under the user's line.
 * Every other open item on the event's old day is named to the AI by id, to move or close with
 * change_item if it is the same thing; nothing here reads the titles to guess which. Gives the
 * notes for the AI; never a change it did not make.
 */
export async function followEvent(
  t: ListTurn | null,
  ev: EventChanged,
  now: Date,
  /**
   * After a Yes on a card no AI reads the notes: each item on the event's old day is offered as
   * its own "Move this too?" card under the user's line instead, for their press (Noor, eval 14).
   */
  opts: { offer?: boolean } = {}
): Promise<string[]> {
  const db = (await memory()).db;
  const r = await db.query<{
    id: string;
    title: string;
    kind: string;
    due: string | Date | null;
    due_day: string | null;
    event_ref: string | null;
  }>(
    `select id, title, kind, due, due_day, event_ref from keepers
     where status in ('open', 'maybe-changed') and kind <> 'scam'`
  );
  const dueOf = (k: (typeof r.rows)[number]) =>
    dueFrom(
      k.due ? new Date(k.due).toISOString() : null,
      k.due_day ? (String(k.due_day).slice(0, 10) as Day) : null
    );
  const notes: string[] = [];
  const linked = r.rows.filter((k) => k.event_ref === ev.ref);
  for (const k of linked) {
    const due = dueOf(k);
    if (!due) continue;
    if (!ev.to) {
      notes.push(
        `Item ${k.id} on their list, ${quoted(k.title)}, is this event. If it no longer happens, close it with change_item (status done or dropped); say what you did.`
      );
      continue;
    }
    const next = dueAfter(due, ev.to);
    // Already where the event went: nothing to move.
    if (sameDue(due, next)) continue;
    if (!t) {
      notes.push(
        `Item ${k.id}, ${quoted(k.title)}, is this event and still says ${dueSaid(due, now)}.`
      );
      continue;
    }
    await changeAndCard(
      t,
      k.id,
      { due: next },
      now,
      { lines: { due: `Moved with its calendar event to ${dueSaid(next, now)}, in a chat` } },
      (a) => `Moved ${quoted(a.before.title)} with its event to ${dueSaid(next, now)}`
    );
    notes.push(
      `Item ${k.id} on their list, ${quoted(k.title)}, moved with the event to ${dueSaid(next, now)}; Uuli shows that under their message with Undo. Say so.`
    );
  }
  // Not linked: every open item on the event's old day, by id. The AI, or the user's press, judges
  // which is the same thing.
  const oldDay = dueDay(ev.was);
  const sameDay = r.rows.filter((k) => {
    const due = dueOf(k);
    return k.event_ref !== ev.ref && !!due && dueDay(due) === oldDay;
  });
  for (const k of sameDay) {
    const due = dueOf(k);
    if (opts.offer && t?.line && ev.to && due) {
      await offerMoveToo(t, k, dueAfter(due, ev.to), ev.ref, now);
      continue;
    }
    notes.push(
      ev.to
        ? `Item ${k.id} on their list, ${quoted(k.title)}, is due ${dueSaid(dueOf(k), now)}, the event's old day. If it is the same trip, visit or appointment, move it too with change_item (due) to fit the event's new time, this turn, and say so; if it is not, leave it. Never say it moved unless change_item did.`
        : `Item ${k.id} on their list, ${quoted(k.title)}, is due ${dueSaid(dueOf(k), now)}, the event's day. If it was only for this event, close it with change_item (status dropped), this turn, and say so; if not, leave it.`
    );
  }
  return notes;
}

/**
 * A new event a chat added for one item on the list, as the AI named it by id (add_event's
 * `item`): the item takes the event's time and is linked to it, with its own card and Undo under
 * the user's line, as an item follows its event when the event moves. Only after the event was
 * made at the user's word. Gives the note for the AI. Nothing here reads a title.
 */
export async function itemForEvent(
  t: ListTurn | null,
  rawId: string,
  ev: { ref: string; at: Due },
  now: Date
): Promise<string> {
  const id = bareId(rawId);
  const no = await openOrWhy(id, now);
  if (no) return `${no} The event was added; the list did not change.`;
  const k = (await colsOf([id])).get(id)!;
  const was = dueOfCols(k);
  const next = was ? dueAfter(was, ev.at) : ev.at;
  const db = (await memory()).db;
  // The AI named this item as the event's own: linked to it from now on, whatever it was before.
  await db.query(`update keepers set event_ref = $2 where id = $1`, [id, ev.ref]);
  if (was && sameDue(was, next))
    return `Item ${id} on their list, ${quoted(k.title)}, is this event now, already ${dueSaid(next, now)}.`;
  if (!t)
    return `Item ${id}, ${quoted(k.title)}, is this event and still says ${dueSaid(was, now)}.`;
  const { applied } = await changeAndCard(
    t,
    id,
    { due: next },
    now,
    { lines: { due: `Moved to its calendar event, ${dueSaid(next, now)}, in a chat` } },
    (a) => `Moved ${quoted(a.before.title)} with its event to ${dueSaid(next, now)}`
  );
  return applied?.changed.length
    ? `Item ${id} on their list, ${quoted(k.title)}, moved to the event's time, ${dueSaid(next, now)}; Uuli shows that under their message with Undo. Say so.`
    : `Item ${id} on their list, ${quoted(k.title)}, did not move and still says ${dueSaid(was, now)}. Say so.`;
}

/** "Move this too?" under the user's line: a move that waits for their Move or Not now. */
async function offerMoveToo(
  t: ListTurn,
  k: { id: string; title: string },
  due: Due,
  event: string,
  now: Date
): Promise<void> {
  const db = (await memory()).db;
  const r = await db.query<{ noted: ListCard[] | null }>(
    `select noted from chat_messages where id = $1 and role = 'you'`,
    [t.line]
  );
  // One offer per item under a line: a second Yes on the same event offers nothing new.
  if ((r.rows[0]?.noted ?? []).some((n) => n.waiting && n.follow?.item === k.id)) return;
  const card: ListCard = {
    id: `list:${randomUUID()}`,
    text: `Move ${quoted(k.title)} to ${dueSaid(due, now)} too?`,
    fresh: false,
    cares: [],
    tool: 'change_item',
    waiting: true,
    act: 'Move',
    follow: { item: k.id, due, event }
  };
  await db.query(
    `update chat_messages set noted = coalesce(noted, '[]'::jsonb) || $2::jsonb
     where id = $1 and role = 'you'`,
    [t.line, JSON.stringify([card])]
  );
  if (t.chat) (await import('../chats.ts')).cardChanged(t.chat);
}

/**
 * Move on a "Move this too?" card: the item moves to the event's new time, linked to the event
 * from now on, with its own card and Undo in the card's place. The press is the user's word.
 * Gives why when nothing moved (the card is gone, or the item is no longer open).
 */
export async function moveToo(
  chat: string,
  line: string,
  cardId: string,
  now = new Date()
): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  const db = (await memory()).db;
  const r = await db.query<{ noted: ListCard[] | null }>(
    `select noted from chat_messages where id = $1 and chat_id = $2 and role = 'you'`,
    [line, chat]
  );
  const offer = (r.rows[0]?.noted ?? []).find((n) => n.id === cardId);
  if (offer?.waiting && offer.offer) return runOffer(chat, line, offer, now);
  if (!offer?.waiting || !offer.follow) return { ok: false, why: 'That card is no longer here.' };
  const { item, due, event } = offer.follow;
  const gone = async () => {
    const held = await db.query<{ noted: ListCard[] | null }>(
      `select noted from chat_messages where id = $1`,
      [line]
    );
    const rest = (held.rows[0]?.noted ?? []).filter((n) => n.id !== cardId);
    await db.query(`update chat_messages set noted = $2::jsonb where id = $1`, [
      line,
      rest.length ? JSON.stringify(rest) : null
    ]);
  };
  const why = await openOrWhy(item, now);
  if (why) {
    await gone();
    return { ok: false, why: 'That item is not open on your list any more.' };
  }
  const t: ListTurn = { chat, line, own: ownWords(''), done: [] };
  const { applied } = await changeAndCard(
    t,
    item,
    { due },
    now,
    { lines: { due: `Moved with its calendar event to ${dueSaid(due, now)}` } },
    (a) => `Moved ${quoted(a.before.title)} with its event to ${dueSaid(due, now)}`
  );
  if (applied) await linkEvent(db, item, event);
  await gone();
  return { ok: true, text: t.done[0]?.card ?? offer.text };
}

/**
 * The button on an offer card (`gateOf`): the change it offered, made now with its own card and Undo
 * in the offer's place. The press is the user's yes. Gives why when nothing changed.
 */
async function runOffer(
  chat: string,
  line: string,
  card: ListCard,
  now: Date
): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  const db = (await memory()).db;
  const t: ListTurn = { chat, line, own: ownWords(''), done: [], pressed: true };
  const o = asChange(card.offer!);
  const read =
    o.tool === 'change_item'
      ? await changeItem(t, o.id, o.after, now)
      : o.tool === 'add_item'
        ? await addItem(t, o.args, now)
        : await mergeItems(t, o.ids, now);
  // The offer leaves the line either way: done, or no longer possible.
  const held = await db.query<{ noted: ListCard[] | null }>(
    `select noted from chat_messages where id = $1`,
    [line]
  );
  const rest = (held.rows[0]?.noted ?? []).filter((n) => n.id !== card.id);
  await db.query(`update chat_messages set noted = $2::jsonb where id = $1`, [
    line,
    rest.length ? JSON.stringify(rest) : null
  ]);
  const made = t.done[0]?.card;
  if (made) return { ok: true, text: made };
  return { ok: false, why: read.notes[0]?.replace(/^Nothing changed: /, '') || 'Nothing changed.' };
}

/**
 * add_item: something new on the list, its title the job. The AI's call is the intent, through
 * the consent gate like every change; beside a draft it is offered ("Also add …?"). With
 * `waiting_on`, the new item waits on that person from the start. The title is the job as the AI
 * gave it; `top` puts an item with no due of its own on today. The same words exactly answer with
 * the item already there. When the AI names an open item as the same job (`same_as`, an id from
 * list_items), it is added and offered as "Same as …? Join", never joined without the press.
 * docs/decisions/2026-12-08_an-add-the-ai-makes-is-the-ask.md
 */
export async function addItem(
  t: ListTurn,
  rawArgs: AddArgs & { because?: string; said?: string },
  now: Date,
  call: ToolCall = {}
): Promise<LiveRead> {
  // Only the item's own fields are kept on an offer: the gate's two fields are the call's.
  const args: AddArgs = {
    title: rawArgs.title,
    ...(rawArgs.due !== undefined ? { due: rawArgs.due } : {}),
    ...(rawArgs.zone !== undefined ? { zone: rawArgs.zone } : {}),
    ...(rawArgs.who !== undefined ? { who: rawArgs.who } : {}),
    ...(rawArgs.from !== undefined ? { from: rawArgs.from } : {}),
    ...(rawArgs.waiting_on !== undefined ? { waiting_on: rawArgs.waiting_on } : {}),
    ...(rawArgs.top === true ? { top: true } : {}),
    ...(rawArgs.same_as !== undefined ? { same_as: rawArgs.same_as } : {})
  };
  const read = args.due ? readToolDue(args.due, args.zone) : { due: null };
  if ('why' in read) return nothing(read.why);
  // At the top, with no day of its own, it is for today, in Now.
  const due: Due | null = read.due ?? (args.top ? { day: dayOf(now) } : null);
  const title = args.title.trim();
  if (!title) return nothing('Nothing changed: the title was empty.');
  // The open item the AI says is the same job: an id it was given, else refused.
  const sameAs = args.same_as?.trim() ? bareId(args.same_as) : null;
  const like = sameAs ? await listRow(sameAs, { now }) : null;
  if (sameAs && (!like || (like.status !== 'open' && like.status !== 'maybe-changed')))
    return nothing(
      `Nothing changed: no open item on the list has the id ${sameAs}. Call list_items for the ids.`
    );
  // Who has it now, when it waits on someone: '' for "them", null when it is the user's to do.
  const on = args.waiting_on === undefined ? null : waiterOf(args.waiting_on);
  if (on) {
    // A name the AI gives is the user's word, through the door as anything they type.
    const door = await judge(YOU, { title: on });
    if (door.action === 'drop')
      return nothing('Nothing changed: a rule in Settings keeps that name out of Uuli.');
  }
  const held = await gateOf(t, call, { tool: 'add_item', args }, async () => ({
    text: `Add ${quoted(title)} to your list${due ? `, ${dueSaid(due, now)}` : ''}?`,
    act: 'Add'
  }));
  if (held) return held;
  const db = (await memory()).db;
  const r = await remember(db, title, {
    app: CHAT_APP,
    typed: true,
    ...(due ? { due } : {}),
    ...(args.from ? { context: args.from.slice(0, 600) } : {})
  });
  if (!r.ok) return nothing('Uuli could not save that item. Nothing changed.');
  if (!r.undo) {
    const k = (await colsOf([r.id])).get(r.id);
    return {
      heading: 'Their list',
      lines: k ? [changedLine(r.id, k, 'already on the list, so nothing was added.')] : [],
      notes: [
        ...(k ? [] : ['It was already on the list, so nothing was added.']),
        ...(on !== null && k
          ? [`To say it waits on someone, use change_item with id ${r.id} and holder.`]
          : [])
      ]
    };
  }
  // Who asked, when the item is someone's ask: theirs to answer, taken on since the user put it there.
  const who = args.who?.trim().slice(0, 80) || null;
  if (who) await db.query(`update keepers set who = $2, kind = 'ask' where id = $1`, [r.id, who]);
  if (on !== null)
    await applyChange(
      db,
      { item: r.id, after: { holder: on || 'them' }, because: t.because ?? '' },
      { ...CHAT, now, truth: undefined }
    );
  const ops = due
    ? [said(r.id, 'add_item', 'item.due', { due }, 'You put it on your list with a date.')]
    : [];
  const truth = await truthOf('chat-add-item', ops, now);
  const card =
    on === null
      ? `On your list: ${quoted(title)}, ${dueSaid(due, now)}`
      : `Waiting on ${on || 'them'}: ${quoted(title)}, ${dueSaid(due, now)}`;
  await keepCard(
    t,
    { tool: 'add_item', ids: [r.id], card },
    { added: [{ id: r.id, title }], ...(truth ? { truth } : {}) }
  );
  const k = (await colsOf([r.id])).get(r.id)!;
  // The same job already listed in other words, as the AI named it: asked under their line.
  const near = like && like.id !== r.id ? like : null;
  if (near && t.line)
    await offerCard(
      t,
      { tool: 'merge_items', ids: [near.id, r.id] },
      `Same as ${quoted(near.title)}? Join them`,
      'Join'
    );
  return {
    heading: 'What changed on their list',
    lines: [
      changedLine(
        r.id,
        k,
        on === null
          ? `added, due ${dueSaid(due, now)}.`
          : `added under Waiting on them, waiting on ${on || 'them'}, due ${dueSaid(due, now)}.`
      )
    ],
    notes:
      near && t.line
        ? [
            `It may be the same job as item ${near.id}: Uuli asks them under their message whether to join the two. Do not merge them yourself.`
          ]
        : []
  };
}

/** merge_items: one thing on the list once. The first id stays; the rest join it. */
export async function mergeItems(
  t: ListTurn,
  rawIds: string[],
  now: Date,
  call: ToolCall = {}
): Promise<LiveRead> {
  const ids = [...new Set(rawIds.map(bareId))];
  if (ids.length < 2)
    return nothing('Nothing changed: give two or more ids, the one to keep first.');
  for (const id of ids) {
    const no = await openOrWhy(id, now);
    if (no) return nothing(no);
  }
  const held = await gateOf(t, call, { tool: 'merge_items', ids }, async () => ({
    text: `Make ${await titleFor(ids[0])} and ${ids.length === 2 ? await titleFor(ids[1]) : `${ids.length - 1} others`} one item?`,
    act: 'Join'
  }));
  if (held) return held;
  const [keep, ...rest] = ids;
  const db = (await memory()).db;
  const before = await colsOf(ids);
  const kept = before.get(keep)!;
  // Each joins the first through the one join (`mergeInto`): its evidence and the user's yes go
  // to the kept item, which keeps its own date unless it has none, and it leaves the list.
  for (const other of rest) await mergeInto(db, keep, other, now, { keepDue: true, claims: false });
  const after = await colsOf(ids);
  // One word of the user's for the whole join, so the card's one Undo takes it all back.
  const ops = [
    ...rest.map((id) =>
      said(
        id,
        'merge_items',
        'item.status',
        { status: 'dismissed' },
        'You said it is the same thing as another item.'
      )
    ),
    ...(after.get(keep)!.committed && !kept.committed
      ? [said(keep, 'merge_items', 'item.owner', { owner: 'you' }, 'You said you will do it.')]
      : [])
  ];
  const truth = await truthOf('chat-merge-items', ops, now);
  const card = `One item on your list: ${quoted(after.get(keep)!.title)}`;
  await keepCard(
    t,
    { tool: 'merge_items', ids, card },
    {
      rows: ids.map((id) => ({
        id,
        title: before.get(id)!.title,
        before: before.get(id)!,
        after: after.get(id)!
      })),
      ...(truth ? { truth } : {})
    }
  );
  return {
    heading: 'What changed on their list',
    lines: [
      changedLine(keep, after.get(keep)!, `kept as the one item; ${rest.join(', ')} joined it.`)
    ],
    notes: []
  };
}

/** Whether a stored note is a list tool's card. */
export const isListCard = (n: { id?: unknown; tool?: unknown }): boolean =>
  typeof n.tool === 'string' && (LIST_TOOL_NAMES as readonly string[]).includes(n.tool);

/** For the eval and tests: a due as a day or time for the tool's own words. */
export const dueOfCols = (k: Pick<ItemCols, 'due' | 'due_day'>): Due | null =>
  dueFrom(k.due, k.due_day && isDay(k.due_day) ? k.due_day : null);
