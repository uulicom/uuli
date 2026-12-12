// The one writer of a list item's state (docs/decisions/2026-12-09_your-list-item-has-one-state.md).
// An item's state is five fields: who has it (`holder`), where the user stands with whoever asked
// (`answer`), whether it is open, done or dropped (`status`), when it is due and what it says. Every
// caller says the state after, never a verb, and `applyChange` writes it: a button, a chat's
// change_item, the Add box, the watcher, a Listed line and the connected AI over MCP. It checks
// pins (another person's line never moves a date or a title the user set), writes the row, its
// history line and the user's word through the truth layer, holds the Undo, and gives back the
// rows before and after (`ItemCols`, the form old Undo cards keep) and what is linked to the item.
// The one reader is `sectionOf` in `#lib/keepers/item-state.ts`.
import { excerpt } from './excerpt.ts';
import {
  type ClaimBound,
  type ClaimId,
  type Due,
  type ItemAnswer,
  type ItemChange,
  type ItemState,
  type ItemStatus,
  type Day,
  type SlotValues
} from '@uuli/contract';
import { memory, type Db } from '@uuli/memory';
import { SAID_NO, type Reason } from '#lib/keepers/types.ts';
import { answerOf, dueOfRow, statusOf } from '#lib/keepers/item-state.ts';
import { judge } from '../core/door.ts';
import { apply as truthApply, type NewClaim, type TruthOp } from '../truth/apply.ts';
import { listRow } from '../truth/list.ts';
import { copyBefore, holdUndo } from '../undo.ts';
import { YOU } from '../you.ts';
import { pinsOf } from './pins.ts';
import { waiterOf, waitLine } from './waiting.ts';
import { sayWhen, type AiChange, type HistoryLine, type Keeper } from './keepers.ts';

export {
  answerOf,
  holderOf,
  sectionOf,
  sectionOfRow,
  stateOf,
  statusOf
} from '#lib/keepers/item-state.ts';

/** The fields Undo puts back, as a chat's card keeps them. Old cards stored these, so it stays. */
export interface ItemCols {
  status: string;
  due: string | null;
  due_day: Day | null;
  committed: boolean;
  kind: string;
  title: string;
  title_by: string;
  confidence: string;
  ask_again: boolean;
  reason: string | null;
  who: string | null;
  /** Who it waits on (Waiting on them); null while it is the user's. Absent in cards kept before. */
  waiting_on?: string | null;
}

/** One item a change touched: how it stood before and as the change left it. */
export interface ItemRows {
  id: string;
  title: string;
  before: ItemCols;
  after: ItemCols;
}

const COLS = `id, status, due, due_day::text as due_day, committed, kind, title, title_by,
  confidence, ask_again, reason, who, waiting_on`;

/** The fields of these items as they stand, by id. */
export async function colsOf(ids: string[], db?: Db): Promise<Map<string, ItemCols>> {
  const r = await (db ?? (await memory()).db).query<
    ItemCols & { id: string; due: Date | string | null }
  >(`select ${COLS} from keepers where id = any($1::text[])`, [ids]);
  return new Map(
    r.rows.map((k) => [
      k.id,
      {
        status: k.status,
        due: k.due ? new Date(k.due).toISOString() : null,
        due_day: (k.due_day as Day | null) ?? null,
        committed: k.committed,
        kind: k.kind,
        title: k.title,
        title_by: k.title_by,
        confidence: k.confidence,
        ask_again: k.ask_again,
        reason: k.reason ?? null,
        who: k.who ?? null,
        waiting_on: k.waiting_on ?? null
      }
    ])
  );
}

const sameCol = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Undo of a change kept on a card: each field still as the change left it goes back to how it
 * stood. A field changed since by anyone else stays. Gives how many items went back.
 */
export async function putBack(rows: readonly ItemRows[], now = new Date()): Promise<number> {
  if (!rows.length) return 0;
  const db = (await memory()).db;
  const current = await colsOf(
    rows.map((r) => r.id),
    db
  );
  let back = 0;
  // The later change first, so an item changed twice ends as it was before the first.
  for (const r of [...rows].reverse()) {
    const is = current.get(r.id);
    if (!is) continue;
    const cols = (Object.keys(r.before) as (keyof ItemCols)[]).filter(
      (c) => !sameCol(r.before[c], r.after[c]) && sameCol(is[c], r.after[c])
    );
    if (!cols.length) continue;
    const set: Partial<ItemCols> = {};
    for (const c of cols) (set as Record<string, unknown>)[c] = r.before[c];
    // Column names are `ItemCols`' own, never a caller's text.
    await db.query(
      `update keepers set ${cols.map((c, i) => `"${c}" = $${i + 2}`).join(', ')},
         history = history || $${cols.length + 2}::jsonb
       where id = $1`,
      [
        r.id,
        ...cols.map((c) => set[c] ?? null),
        JSON.stringify([{ at: now.toISOString(), change: 'Back as it was: you pressed Undo' }])
      ]
    );
    Object.assign(is, set);
    back++;
  }
  return back;
}

/** Who said a change, and how the writer keeps it. */
export interface ChangeBy {
  /**
   * The user (typed, pressed, said in a chat), another person (a line in their messages), or the
   * user's connected AI over MCP. Another person's line never changes a date or a title the user
   * set (`pinsOf`), and never answers for the user.
   */
  who: 'you' | 'them' | 'your-ai';
  /** The person, for another person's line, as the history names them. */
  name?: string | null;
  /** Where it was said, for the history: "in a chat", "on your list". */
  how: string;
  now: Date;
  /** The line it came from, by id: it joins the item's evidence. */
  line?: string;
  /**
   * The user's word on each changed field, through the truth layer's one writer, as this action.
   * None when absent: another person's line is kept by its own caller (`itemSaid`).
   */
  truth?: {
    action: string;
    receipt?: { source: string; detail: string };
    bound?: ClaimBound;
    words?: string;
    /** Only these fields are the user's word; the rest are kept by the caller (a message's own). */
    only?: (keyof ItemState)[];
  };
  /** Hold an Undo handle (`undo.ts`) for the change. Default true. */
  undo?: boolean;
  /** Whose words a new title is. Default: the user's for `you`, the AI's otherwise. */
  titleBy?: Keeper['title_by'];
  /** A caller's own history line for a field, in place of the writer's; null writes none. */
  lines?: Partial<Record<keyof ItemState, string | null>>;
  /** Why a dropped item went. Default `no-action`; null keeps none (a row's plain Dismiss). */
  reason?: Reason | null;
  /** What the connected AI changed, kept for "Your AI changed" with its Undo. */
  aiChange?: AiChange;
  /** Lines the caller adds to the history before the writer's own (what someone wrote). */
  before?: HistoryLine[];
  checkIn?: Due | null;
  /** Lines the caller adds after, when the change wrote any (the user's note with a no). */
  then?: HistoryLine[];
  /** The user looked at the item's date just now (Another day, It moved). */
  checked?: true;
  /**
   * The caller has checked that this closed item may change without opening it (a press on its own
   * card). Without it a closed item changes only when the change opens it (`after.status` open).
   */
  closedOk?: true;
}

/** What a change did, for the caller's card, toast and answer. */
export interface Applied {
  id: string;
  before: ItemCols;
  after: ItemCols;
  /** The fields that changed, in the order written. */
  changed: (keyof ItemState)[];
  /** Fields the user set that another person's line left as they were. */
  kept: ('due' | 'title')[];
  /** Fields the door kept out (a holder's name or a title a rule names). */
  held: ('holder' | 'title')[];
  /** Uuli's words for each change, in order: "yours to do", "a maybe", "done". */
  said: string[];
  claims: NewClaim[];
  /** The truth layer's change, for Undo; null with none. */
  truth: number | null;
  /** The Undo handle (`/api/undo`); null when nothing changed or none was asked for. */
  undo: string | null;
  /** What hangs off the item, for whatever follows the change: its calendar event and the user's words on it. */
  linked: { event: string | null; claims: ClaimId[] };
}

/** A change in the state's own shape: the item, the fields after, and the words it rests on. */
export type StateChange = Omit<ItemChange, 'item'> & { item: string };

/** The history line of each answer, after the writer's `how`. */
const ANSWER_LINE: Record<Exclude<ItemAnswer, 'none'>, (how: string) => string> = {
  asked: (how) => `Asked of you: you have not said yes, ${how}`,
  maybe: (how) => `You said maybe: still a question, ${how}`,
  yes: (how) => `You said yes, ${how}`,
  no: (how) => `${SAID_NO}, ${how}`,
  offered: (how) => `You offered it, ${how}`
};

/** Uuli's words for each answer. */
const ANSWER_SAID: Record<Exclude<ItemAnswer, 'none'>, string> = {
  asked: 'not a yes yet',
  maybe: 'a maybe',
  yes: 'you said yes',
  no: 'you said no',
  offered: 'you offered'
};

const sameDue = (a: Due | null, b: Due | null) => JSON.stringify(a) === JSON.stringify(b);
const cut = (t: string, n = 120) => (t.length > n ? `${excerpt(t, n - 1).trimEnd()}…` : t);

/** A holder as the row keeps it: null for the user, '' for someone not named, else the name. */
function heldBy(h: string): string | null {
  if (h === 'you') return null;
  return h === 'them' ? '' : waiterOf(h);
}

/**
 * Writes one change to one item: only the fields given, each only when it differs from how the
 * item stands, so two fields at once equal the two single changes in either order. A closed item
 * changes only when the change opens it or the caller passes `closedOk`; otherwise nothing is
 * written and nothing comes back changed. Null when there is no such item. Status, holder, due and title are written in that order
 * and the answer last, so the newest history line is where the user stands.
 */
export async function applyChange(
  db: Db,
  change: StateChange,
  by: ChangeBy
): Promise<Applied | null> {
  const id = change.item;
  const r = await db.query<Keeper>(`select * from keepers where id = $1`, [id]);
  const k = r.rows[0];
  if (!k) return null;
  const after = change.after;
  // An earlier Still on can keep a stored done row open on every screen. In that
  // case Done is a real change, including its settling claim and the user's Undo.
  const stillOpen =
    k.status === 'done' &&
    after.status === 'done' &&
    by.who === 'you' &&
    !!by.truth &&
    (await listRow(id, { now: by.now }))?.status === 'open';
  // A closed item is changed only by a change that opens it, or by a caller that says it checked
  // (`closedOk`): a new caller that skips its own check can never move, rename or answer one.
  if (statusOf(k.status) !== 'open' && after.status !== 'open' && !by.closedOk && !stillOpen) {
    const as = (await colsOf([id], db)).get(id)!;
    return {
      id,
      before: as,
      after: { ...as },
      changed: [],
      kept: [],
      held: [],
      said: [],
      claims: [],
      truth: null,
      undo: null,
      linked: { event: k.event_ref ?? null, claims: [] }
    };
  }
  const copy =
    by.undo === false
      ? null
      : await copyBefore(db, [{ table: 'keepers', where: 'id = $1', params: [id] }]);
  const before = (await colsOf([id], db)).get(id)!;
  const at = by.now.toISOString();
  const name = by.name?.trim() || 'They';
  const pins = by.who === 'them' ? await pinsOf(k) : { due: false, title: false };
  const set: Record<string, unknown> = {};
  const history: HistoryLine[] = [...(by.before ?? [])];
  const changed: (keyof ItemState)[] = [];
  const kept: ('due' | 'title')[] = [];
  const held: ('holder' | 'title')[] = [];
  const said: string[] = [];
  const ops: TruthOp[] = [];
  const claim = <S extends 'item.status' | 'item.due' | 'item.owner' | 'item.summary'>(
    field: keyof ItemState,
    slot: S,
    value: SlotValues[S],
    text: string
  ) => {
    if (!by.truth || (by.truth.only && !by.truth.only.includes(field))) return;
    ops.push({
      op: 'add',
      claim: {
        subject: `item:${id}`,
        slot,
        value: value as NewClaim['value'],
        text,
        source: 'you',
        force: 'settles',
        bound: by.truth.bound ?? 'exact',
        ...(by.truth.words ? { words: by.truth.words, wordsBy: 'you' as const } : {}),
        ...(by.truth.receipt ? { receipts: [by.truth.receipt] } : {})
      }
    });
  };
  const line = (field: keyof ItemState, text: string, extra: Partial<HistoryLine> = {}) => {
    const own = by.lines?.[field];
    if (own !== null) history.push({ at, change: own ?? text, ...extra });
  };

  // Status first. Each field is written whatever else the change says, so a change of two fields
  // is the two single changes in either order. A closed item got here only by being opened or by a
  // caller that checked (`closedOk`, above).
  const status: ItemStatus | undefined = after.status;
  // A passed item reads as done, but "past" only means its time went by unclosed: the user's Done
  // on it is a real change, stored as done with its history line.
  if (
    status &&
    (status !== statusOf(k.status) || stillOpen || (status === 'done' && k.status === 'past'))
  ) {
    if (status === 'open') {
      set.status = 'open';
      set.reason = null;
      line('status', `Open again: ${by.how}`, { status: true });
      claim('status', 'item.status', { status: 'open' }, 'You opened it again.');
      said.push('open again');
    } else if (status === 'done') {
      set.status = 'done';
      line('status', `Done: ${by.how}`);
      claim('status', 'item.status', { status: 'done' }, 'You said it is done.');
      said.push('done');
    } else {
      set.status = 'dismissed';
      set.reason = by.reason === undefined ? 'no-action' : by.reason;
      line('status', `Off your list: ${by.how}`);
      claim('status', 'item.status', { status: 'dismissed' }, 'You took it off your list.');
      said.push('off your list');
    }
    changed.push('status');
  } else if (status === 'open' && k.status === 'maybe-changed') {
    set.status = 'open';
  }

  if (after.holder !== undefined) {
    const to = heldBy(after.holder);
    const passes = !to || by.who === 'them' || (await judge(YOU, { title: to })).action !== 'drop';
    if (!passes) held.push('holder');
    else if (to !== (k.waiting_on ?? null)) {
      set.waiting_on = to;
      line('holder', waitLine(to, by.how), { status: true, checkIn: null });
      said.push(to === null ? 'yours to do' : `waiting on ${to || 'them'}`);
      changed.push('holder');
    }
  }

  if (by.checkIn !== undefined && !held.includes('holder')) {
    history.push({
      at,
      status: true,
      checkIn: by.checkIn,
      change: by.checkIn ? 'Check in ' + sayWhen(by.checkIn, by.now) : 'No check-in scheduled'
    });
  }

  const was = dueOfRow(k);
  if (after.due !== undefined && !sameDue(after.due, was)) {
    const next = after.due;
    if (pins.due && was && next) {
      history.push({
        at,
        change: `${name} said ${sayWhen(next, by.now)}; you set ${sayWhen(was, by.now)}, so it stays`
      });
      kept.push('due');
    } else {
      set.due = next && 'at' in next ? next.at : null;
      set.due_day = next && 'day' in next ? next.day : null;
      // A new date settles "may have changed", unless this change closes it.
      if (k.status === 'maybe-changed' && set.status === undefined) set.status = 'open';
      if (by.who === 'them') set.confidence = 'heard';
      line(
        'due',
        by.who === 'them'
          ? next
            ? was
              ? `${name} said ${sayWhen(next, by.now)} (was ${sayWhen(was, by.now)})`
              : `${name} said ${sayWhen(next, by.now)}`
            : `${name} said it has no date now`
          : next
            ? `Due ${sayWhen(next, by.now)}: ${by.how}`
            : `No due date: ${by.how}`,
        { dueBy: by.who === 'them' ? 'them' : 'you' }
      );
      claim('due', 'item.due', { due: next }, 'You gave it a date.');
      said.push(next ? `due ${sayWhen(next, by.now)}` : 'no date');
      changed.push('due');
    }
  }

  const title = after.title && excerpt(after.title.replace(/\s+/g, ' ').trim(), 200);
  if (title && title !== k.title) {
    if (pins.title) kept.push('title');
    else if (by.who !== 'them' && (await judge(YOU, { title })).action === 'drop')
      held.push('title');
    else {
      set.title = title;
      set.title_by = by.titleBy ?? (by.who === 'you' ? 'you' : 'ai');
      line('title', `Now: ${title} (was: ${cut(k.title)})`, { status: true });
      claim('title', 'item.summary', { summary: title }, 'You renamed it.');
      said.push('renamed');
      changed.push('title');
    }
  }

  // The answer last. Another person's line never answers for the user.
  const a = after.answer;
  if (a && a !== 'none' && by.who !== 'them' && a !== answerOf(k)) {
    const yes = a === 'yes' || a === 'offered';
    set.committed = yes;
    // An offer is the user's promise; a not-yes is an ask still to answer, whoever made it, so
    // every reader puts it in Waiting on you from its kind and `committed` alone.
    if (a === 'offered') set.kind = 'promise';
    else if (!yes && (k.kind === 'promise' || k.kind === 'remember')) set.kind = 'ask';
    line('answer', ANSWER_LINE[a](by.how), { status: true, answer: a });
    claim(
      'answer',
      'item.owner',
      { owner: yes ? 'you' : 'them' },
      yes ? 'You said you will do it.' : 'You have not said yes to it.'
    );
    said.push(ANSWER_SAID[a]);
    changed.push('answer');
  }

  if (changed.length && by.then) history.push(...by.then);
  // The user's word on the status or the date settles what their AI changed, even when the item
  // already stands that way, so its Undo can never take back what the user just said.
  if (by.who === 'you' && (after.status !== undefined || after.due !== undefined) && k.ai_change)
    set.ai_change = null;
  if (changed.length && by.checked) set.checked = at;
  const nothing = !history.length && !Object.keys(set).length && !by.line && !by.aiChange;
  if (nothing) {
    const same = { ...before };
    return {
      id,
      before,
      after: same,
      changed,
      kept,
      held,
      said,
      claims: [],
      truth: null,
      undo: null,
      linked: { event: k.event_ref ?? null, claims: [] }
    };
  }
  if (changed.length || set.status) {
    set.ask_again = false;
    set.ai_change = null;
    // The user's own word on an item Uuli was not sure of settles whose it is: a press, a typed
    // change or their own line about it. Another person's line never does.
    if (by.who === 'you' && k.unsure) set.unsure = false;
  }
  if (by.aiChange) set.ai_change = JSON.stringify(by.aiChange);
  const cols = Object.keys(set);
  const params: unknown[] = [id, ...cols.map((c) => set[c])];
  // Column names are this function's own, never a caller's text.
  const assigns = cols.map((c, i) =>
    c === 'due'
      ? `due = $${i + 2}::timestamptz`
      : c === 'due_day'
        ? `due_day = $${i + 2}::date`
        : c === 'ai_change'
          ? `ai_change = $${i + 2}::jsonb`
          : `"${c}" = $${i + 2}`
  );
  params.push(JSON.stringify(history));
  assigns.push(`history = history || $${params.length}::jsonb`);
  if (by.line) {
    params.push(JSON.stringify([by.line]));
    assigns.push(
      `evidence = (select jsonb_agg(distinct e) from jsonb_array_elements(evidence || $${params.length}::jsonb) e)`
    );
  }
  // Do not overwrite a dismissal or another close that won while a reply was sending.
  const guard = set.status === 'done' && !by.closedOk;
  if (guard) params.push(k.status);
  const saved = await db.query(
    `update keepers set ${assigns.join(', ')} where id = $1${guard ? ` and status = $${params.length}` : ''}`,
    params
  );
  if (guard && saved.affectedRows === 0) return null;

  const done = ops.length
    ? await truthApply(by.truth!.action, ops, { now: by.now }).catch((e: unknown) => {
        console.error('uuli: could not keep a list change as the user word', e);
        return null;
      })
    : null;
  const truth = done?.change ?? null;
  const undo = copy && changed.length ? await holdUndo(db, copy, {}, [truth]) : null;
  const afterCols = (await colsOf([id], db)).get(id)!;
  return {
    id,
    before,
    after: afterCols,
    changed,
    kept,
    held,
    said,
    claims: ops.flatMap((o) => ('claim' in o ? [o.claim] : [])),
    truth,
    undo,
    linked: { event: k.event_ref ?? null, claims: done?.added ?? [] }
  };
}

/** A change that opened nothing and changed nothing: no card, no Undo. */
export const changedNothing = (a: Applied | null): boolean => !a || !a.changed.length;
