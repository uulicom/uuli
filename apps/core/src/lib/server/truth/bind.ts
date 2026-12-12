// Every way a correction comes in, bound once by id (docs/decisions/2026-12-07_one-truth-layer.md).
// A press on a card names its claim, item or event; a chat's checked tag names a numbered line;
// when neither names one target, Uuli asks "Did you mean X or Y?" and binds the answer. Nothing
// here reads words to find what a correction is about. Each action is one `apply`, with Undo
// through `undo(change)`.
import type {
  AccessChoice,
  Claim,
  ClaimId,
  ClaimSource,
  Day,
  EventId,
  Holds,
  JsonValue,
  Slot,
  SlotValues,
  SubjectId
} from '@uuli/contract';
import { atHour, dayOf } from '@uuli/contract';
import { memory, type CalendarAheadRow } from '@uuli/memory';
import { sentencesOf } from '#lib/truth/sentences.ts';
import { idsOf } from './about.ts';
import { apply, undo, type Applied, type NewClaim, type TruthOp } from './apply.ts';
import type { FixTag } from './fix-tags.ts';
import { notRejected, rejectedTexts, sameText, sameTextKey } from './held-about.ts';
import { aroundWindow, windowOf } from './holds.ts';
import { ANSWERED, handlesOfNodes, heldByYou, items } from './now.ts';

/**
 * The claim a writer formed under `handle` that is in play now, the latest first. With `ended`, one
 * that stopped being true counts when none is in play: a Topic over since the summer is still on
 * screen, so a correction that names it binds to it.
 */
export async function claimByHandle(
  handle: string,
  opts: { ended?: boolean } = {}
): Promise<Claim | null> {
  const mem = await memory();
  const found = await mem.claims({ handles: [handle], statuses: ['standing', 'contested'] });
  if (found.length || !opts.ended) return found.at(-1) ?? null;
  return (await mem.claims({ handles: [handle], statuses: ['ended'] })).at(-1) ?? null;
}

/** A claim by its id, whatever its status, or null. */
export async function claimById(id: string): Promise<Claim | null> {
  if (!id.startsWith('c:')) return null;
  return (await (await memory()).claims({ ids: [id] }))[0] ?? null;
}

/** The calendar occurrence a Memory node shows (the scan keeps one node per occurrence), by id. */
export async function occurrenceOfNode(node: string): Promise<CalendarAheadRow | null> {
  return (await (await memory()).calendarAhead({ nodes: [node] }))[0] ?? null;
}

/**
 * One of Uuli's own claims, an open list item (`item:<id>`), or the line that doubted a note
 * (`doubt:<the note's claim id>`, `answerDoubt`), to ask "Still right?" about (eval 13).
 */
export interface StillRight {
  claim: ClaimId | `item:${string}` | `doubt:${ClaimId}`;
  text: string;
}

/**
 * Which of these "Still right?" chips still ask: the claim stands and the user has not answered
 * it. A yes keeps it standing with their answer on it; a no replaces it; Undo of either asks again.
 * A chip kept on a chat line shows again on reload only while it still asks.
 */
export async function stillAsking(ids: readonly string[]): Promise<StillRight[]> {
  if (!ids.length) return [];
  const claimIds = ids.filter((id) => id.startsWith('c:'));
  const up = claimIds.length
    ? await (await memory()).claims({ ids: claimIds, statuses: ['standing'] })
    : [];
  const yes = await heldByYou(up.map((c) => c.id));
  const open = await notRejected(up.filter((c) => !yes.has(c.id)));
  const by = new Map<string, StillRight>(
    open.map((c) => [c.id as string, { claim: c.id, text: c.text }])
  );
  // A list item asks while it is open and the user has not set its status themselves.
  const itemIds = ids.filter((id) => id.startsWith('item:')).map((id) => id.slice(5));
  for (const i of itemIds.length ? await items({ ids: itemIds }) : [])
    if (i.status === 'open' && i.slots['item.status']?.by?.source !== 'you')
      by.set(i.ref, { claim: i.ref, text: i.title });
  return ids.flatMap((id) => {
    const s = by.get(id);
    return s ? [s] : [];
  });
}

/**
 * "Still right?" answered on an open list item: yes keeps it open, as the user's word; no takes
 * it off their list (dismissed), with Undo through the change.
 */
export async function stillOnList(id: string, right: boolean, now?: Date): Promise<Applied> {
  return apply(
    'still-right',
    [
      {
        op: 'add',
        claim: {
          subject: `item:${id}`,
          slot: 'item.status',
          value: { status: right ? 'open' : 'dismissed' },
          text: right ? 'You said this is still on.' : 'You said this is off.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ],
    { now }
  );
}

/** What "Not right?" did: the change for Undo, what is kept, the user's words and what to ask. */
export interface NotRightDone {
  change: number | null;
  /** The sentences not ticked, kept as Uuli said them. */
  kept: string[];
  /** The user's words as Uuli shows them ("You told Uuli"), or null when they gave none. */
  told: string | null;
  /** Their words, or the words of what they marked, were held by their own rules. */
  refused: boolean;
  /** Uuli's belief is queued to be written again from their words, by their AI. */
  rewriting: boolean;
  stillRight: StillRight[];
}

/** The user's claim for a correction: their words shown back, or that they marked it not right. */
/** How "Still right?" yes says itself: it makes Uuli's claim theirs, and is no told line itself. */
const STILL_HOLDS = 'You said this still holds: ';

/**
 * Whether a claim of the user's is something they told Uuli: said to Uuli (a told line, a fix, a
 * correction, what their AI saved, a chat's learned line), not read from their own messages about
 * a list item (`origin` names the source it was read from).
 */
export const toldUuli = (c: Claim): boolean =>
  c.origin === null && !c.text.startsWith(STILL_HOLDS) && !ofCare(c);

/**
 * The user's words for a care ("Not quite" on a card), kept under the care's handle. They show
 * where the care shows, and in What you told Uuli; never a second time as a told line.
 */
export const ofCare = (c: Pick<Claim, 'handle'>): boolean => !!c.handle?.startsWith('care:');

/** How a "That's wrong" with no words of the user's is said: the line, not right. */
export const NOT_RIGHT = 'You said this is not right: ';

/** A claim of the user's that only says a line is not right, with nothing in its place. */
export const onlyNotRight = (c: Pick<Claim, 'source' | 'words' | 'text'>): boolean =>
  c.source === 'you' && !c.words && c.text.startsWith(NOT_RIGHT);

/** The user's words as they typed them, on one line: what "You corrected" shows. */
const asTyped = (words: string): string => words.replace(/\s+/g, ' ').trim();

/**
 * The user's claim for a correction. It is their word, never a belief: their words as they typed
 * them (shown as "You corrected"), else the line they marked, not right. The belief in its place is
 * Uuli's, written again from it (`rewriteBelief` in `rebuild.ts`).
 */
function yourWord(
  subject: SubjectId,
  about: string[],
  words: string | null,
  wrong: string[]
): NewClaim {
  return {
    subject,
    about,
    text: words ? asTyped(words) : `${NOT_RIGHT}${wrong.join(' ')}`,
    words,
    wordsBy: words ? 'you' : null,
    source: 'you',
    force: 'settles',
    bound: 'exact'
  };
}

/**
 * "Not right?" on one claim: the user ticks which of its sentences are wrong (none or all: the
 * whole claim) and may say what is right. The claim is replaced by their word; the sentences not
 * ticked are kept as a claim of the same writer, so what was right stays and nothing is spliced.
 */
export async function notRight(
  target: ClaimId,
  opts: { wrong?: readonly number[]; words?: string | null; action?: string; now?: Date } = {}
): Promise<NotRightDone> {
  const t = await claimById(target);
  if (!t) throw new BindError(`No claim ${target}`);
  const all = sentencesOf(t.text);
  const ticked = new Set((opts.wrong ?? []).filter((n) => Number.isInteger(n) && all[n]));
  const whole = ticked.size === 0 || ticked.size === all.length;
  const wrong = whole ? all : all.filter((_, i) => ticked.has(i));
  const kept = whole ? [] : all.filter((_, i) => !ticked.has(i));
  const words = opts.words?.trim() || null;
  // The same text kept twice (a reveal line and the Mirror's copy) is one belief: both go.
  const copies = await sameText([t]);
  const ops: TruthOp[] = [
    {
      op: 'supersede',
      target: t.id,
      also: copies.map((c) => c.id),
      // The tellings it replaced go with it, so its row still opens the chat it came from.
      claim: { ...yourWord(t.subject, t.about, words, wrong), evidence: t.evidence }
    }
  ];
  if (kept.length)
    ops.push({
      op: 'add',
      claim: {
        subject: t.subject,
        about: t.about,
        text: kept.join(' '),
        source: t.source,
        origin: t.origin,
        force: t.force,
        bound: 'exact',
        confidence: t.confidence,
        receipts: t.receipts,
        handle: t.handle ?? null
      }
    });
  const done = await apply(opts.action ?? 'not-right', ops, { now: opts.now });
  // Uuli's belief is written again from what stands and the user's words, never as their words.
  const rewriting = !!words && !done.refused && done.change !== null && (await rewriteAfter(t));
  return {
    change: done.change,
    kept,
    told: words && done.refused === 0 ? asTyped(words) : null,
    refused: done.refused > 0,
    rewriting,
    stillRight: await askedAfter([t, ...copies], done.added, opts.now)
  };
}

/**
 * Queues one rewrite of a corrected belief of Uuli's (decision 6 of round 2): its handle is
 * written again through its writer's gate, held so several corrections make one call.
 */
async function rewriteAfter(c: Claim): Promise<boolean> {
  if (!c.handle || !isRewritten(c)) return false;
  try {
    const r = await import('./rebuild.ts');
    const agent = (await (await memory()).getSetting<AccessChoice>('access'))?.agent;
    if (!agent) return false;
    r.queueRebuild(`${r.BELIEF}${c.handle}`);
    return true;
  } catch (e) {
    console.error('uuli: could not queue a belief to write again', e);
    return false;
  }
}

/** A belief a correction writes again: a reveal or Mirror finding, not a topic or the headline. */
const isRewritten = (c: Pick<Claim, 'source' | 'subject' | 'handle' | 'slot'>): boolean =>
  (c.source === 'uuli.reveal' || c.source === 'uuli.mirror') &&
  c.slot === null &&
  !c.subject.startsWith('topic:') &&
  !!c.handle &&
  !c.handle.startsWith('headline:');

/**
 * What to ask "Still right?" about after a correction of these claims: what the correction bears
 * on (`live/bearing.ts`), by the ids they are about, the messages they were formed from and the
 * same text, each one the correction left open. No AI was given these lines, so the person is
 * asked about each. Never a text the user said is not right. What is left is logged.
 */
async function askedAfter(
  fixed: readonly (Pick<Claim, 'id' | 'subject' | 'about'> & { evidence?: readonly string[] })[],
  added: readonly string[],
  now?: Date
): Promise<StillRight[]> {
  try {
    const { bearingOf, settleBearing, logLeft } = await import('../live/bearing.ts');
    // Every id they are about but `self`, which every claim shares.
    const people = [...new Set(fixed.flatMap(idsOf))];
    const found = await bearingOf(
      {
        people,
        refs: fixed.map((c) => `claim:${c.id}`),
        events: fixed.flatMap((c) => c.evidence ?? [])
      },
      { ...(now ? { now } : {}) }
    );
    // Not what this correction itself wrote, and not a line whose built text rests on what it
    // corrected: that is hidden until it is written again, so there is nothing to ask.
    const fixedIds = new Set<string>(fixed.map((c) => c.id));
    const waiting = new Set(
      (await (await memory()).renderings())
        .flatMap((r) => r.parts)
        .filter((p) => p.rests_on.slice(1).some((id) => fixedIds.has(id)))
        .map((p) => p.rests_on[0])
    );
    const skip = new Set([...added, ...waiting].map((id) => `claim:${id}`));
    const settled = settleBearing(
      found.filter((b) => !skip.has(b.ref)),
      new Set(),
      await rejectedTexts(),
      { ask: true }
    );
    logLeft(settled);
    const answered = await heldByYou(
      settled.flatMap((s) =>
        s.how === 'ask' && s.bearing.ref.startsWith('claim:') ? [s.bearing.ref.slice(6)] : []
      )
    );
    // The most ids shared first. Two lines that read the same are one question; its answer
    // reaches both (`stillRight`).
    const asks = settled
      .filter((s) => s.how === 'ask')
      .map((s) => s.bearing)
      .sort((a, b) => b.links - a.links);
    const seen = new Set<string>();
    return asks.flatMap((b): StillRight[] => {
      const key = sameTextKey(b.text);
      if (seen.has(key)) return [];
      seen.add(key);
      if (b.ref.startsWith('item:')) return [{ claim: b.ref as `item:${string}`, text: b.text }];
      const id = b.ref.slice('claim:'.length) as ClaimId;
      return answered.has(id) ? [] : [{ claim: id, text: b.text }];
    });
  } catch (e) {
    console.error('uuli: could not read what a correction bears on', e);
    return [];
  }
}

/**
 * "That's wrong" on parts of built text (a headline sentence): each part ticked, counted among the
 * parts that show, is replaced by the user's one word, by its own claim (a headline sentence's
 * first), else by every claim it rests on. Parts not ticked rest on their own claims and stay.
 */
export async function partsNotRight(
  key: string,
  wrong: readonly number[],
  opts: { words?: string | null; now?: Date } = {}
): Promise<NotRightDone> {
  const mem = await memory();
  const r = await mem.rendering(key);
  if (!r) throw new BindError(`Nothing built under ${key}`);
  // The ticks count the parts that show: those whose claims all stand.
  const all = [...new Set(r.parts.flatMap((p) => p.rests_on))];
  const up = new Set(
    (all.length ? await mem.claims({ ids: all, statuses: ['standing'] }) : []).map((c) => c.id)
  );
  const shown = r.parts.filter((p) => p.rests_on.every((id) => up.has(id)));
  const parts = wrong.length ? wrong.flatMap((n) => (shown[n] ? [shown[n]] : [])) : shown;
  // A headline sentence is its own claim first, then the lines it cites: only its own is wrong.
  const firsts = await mem.claims({ ids: parts.map((p) => p.rests_on[0]).filter(Boolean) });
  const own = new Set(
    firsts.filter((c) => c.handle?.startsWith('headline:')).map((c) => c.id as string)
  );
  const ids = [
    ...new Set(parts.flatMap((p) => (own.has(p.rests_on[0]) ? [p.rests_on[0]] : p.rests_on)))
  ];
  const held = ids.length ? await mem.claims({ ids, statuses: ['standing'] }) : [];
  if (!held.length) throw new BindError(`No standing claim under ${key}`);
  const words = opts.words?.trim() || null;
  const [first, ...rest] = held;
  const done = await apply(
    'not-right',
    [
      {
        op: 'supersede',
        target: first.id,
        also: rest.map((c) => c.id),
        claim: yourWord(
          first.subject,
          [...new Set(held.flatMap((c) => c.about))],
          words,
          parts.map((p) => p.text)
        )
      }
    ],
    { now: opts.now }
  );
  const kept = shown.filter((p) => !parts.includes(p)).map((p) => p.text);
  return {
    change: done.change,
    kept,
    told: words && done.refused === 0 ? asTyped(words) : null,
    refused: done.refused > 0,
    // A headline sentence is built text: it is written again with the headline (`rewriteStale`).
    rewriting: false,
    stillRight: await askedAfter(held, done.added, opts.now)
  };
}

/**
 * "Still right?" answered: yes keeps the claim, as the user's answer; no replaces it. A line kept
 * twice with the same text is one belief, so the answer reaches every copy, in one action.
 */
export async function stillRight(target: ClaimId, right: boolean, now?: Date): Promise<Applied> {
  const t = await claimById(target);
  if (!t) throw new BindError(`No claim ${target}`);
  const claim: NewClaim = {
    subject: t.subject,
    about: t.about,
    text: right ? `${STILL_HOLDS}${t.text}` : `${NOT_RIGHT}${t.text}`,
    source: 'you',
    force: 'settles',
    bound: 'exact'
  };
  const copies = t.slot === null ? await sameText([t]) : [];
  const ops: TruthOp[] = right
    ? [t, ...copies].map((c) => ({
        op: 'answer',
        target: c.id,
        claim: { ...claim, subject: c.subject, about: c.about }
      }))
    : [{ op: 'supersede', target: t.id, also: copies.map((c) => c.id), claim }];
  return apply('still-right', ops, { now });
}

/** A reveal question's answer as the screen sent it: a button's value, or their own words. */
export type LineAnswer = { button: 'yes' | 'no' } | string;

/**
 * A reveal question answered on its line: the answer is the user's claim, bound to the line's
 * claim by id. The No button says the line's guess is wrong, so it replaces it; Yes or their own
 * words answer it. A button keeps no words of its own: the fact it answered is what shows (eval
 * 13, Bron's "yes" listed as something she told Uuli). Their own words are never read.
 */
export async function answerLine(
  target: ClaimId,
  fact: string,
  answer: LineAnswer,
  opts: { handle?: string; now?: Date; evidence?: EventId[] } = {}
): Promise<Applied> {
  const t = await claimById(target);
  if (!t) throw new BindError(`No claim ${target}`);
  const button = typeof answer === 'string' ? null : answer.button;
  const claim: NewClaim = {
    subject: t.subject,
    about: t.about,
    text: fact,
    words: button ? null : (answer as string).trim(),
    wordsBy: button ? null : 'you',
    ...(button ? { receipts: [{ source: 'you', detail: ANSWERED }] } : {}),
    source: 'you',
    force: 'settles',
    bound: 'exact',
    evidence: opts.evidence ?? [],
    handle: opts.handle ?? null
  };
  return apply('answer', [{ op: button === 'no' ? 'supersede' : 'answer', target: t.id, claim }], {
    now: opts.now
  });
}

/** A side of a clash or a line in a chat, as the truth layer names it. */
export type Target =
  | { kind: 'claim'; claim: Claim }
  | { kind: 'item'; subject: `item:${string}`; id: string }
  | { kind: 'event'; subject: `event:${string}`; row: CalendarAheadRow }
  /** A person Uuli met, by their node: what "Did you mean" offers when a correction names them. */
  | { kind: 'person'; subject: `e:${string}`; name: string };

/**
 * What a cite (a recall line) or a press names, by id: a claim, a list item, a calendar occurrence
 * through its Memory node, or a Memory node or topic through the handle its claim was formed under.
 * Null when it names nothing that can be fixed.
 */
export async function targetOf(cite: string): Promise<Target | null> {
  // A claim a recall line states: the user's (`told:`) or Uuli's (`claim:`), by its id.
  const claimed = /^(?:told|claim):(c:.+)$/.exec(cite)?.[1];
  if (claimed) {
    const c = await claimById(claimed);
    return c ? { kind: 'claim', claim: c } : null;
  }
  const item = /^(?:ahead:keeper|ahead:item|keeper|list|item):(.+)$/.exec(cite)?.[1];
  if (item) {
    const r = await (await memory()).db.query(`select 1 from keepers where id = $1`, [item]);
    return r.rows.length ? { kind: 'item', subject: `item:${item}`, id: item } : null;
  }
  // A screen or a recall line that reads the truth layer names the occurrence itself.
  const event = /^(?:ahead:|calendar:)?event:(.+)$/.exec(cite)?.[1];
  if (event) {
    const [row] = await (await memory()).calendarAhead({ ids: [event] });
    return row ? { kind: 'event', subject: `event:${row.id}`, row } : null;
  }
  const node = /^(?:ahead:node|calendar|node):(.+)$/.exec(cite)?.[1];
  if (node) {
    const row = await occurrenceOfNode(node);
    if (row) return { kind: 'event', subject: `event:${row.id}`, row };
  }
  // A person, by their node (`person:` as a recall line cites them, `e:` as a subject).
  const person = /^(?:person|e):(.+)$/.exec(cite)?.[1];
  if (person) {
    const n = await (await memory()).node(person);
    return n && n.type === 'entity' && n.facts.kind === 'person' && !n.hidden
      ? { kind: 'person', subject: `e:${n.id}`, name: n.label }
      : null;
  }
  // An observation or topic node: the claim it was formed as, by its handle.
  const shown = /^(?:node|thing|topic):(.+)$/.exec(cite)?.[1];
  if (!shown) return null;
  const handle = (await handlesOfNodes([shown])).get(shown);
  const claim = handle ? await claimByHandle(handle, { ended: true }) : null;
  return claim ? { kind: 'claim', claim } : null;
}

/** The words a target shows on the user's own screen, for "Did you mean X or Y?". */
export async function labelOf(t: Target): Promise<string> {
  if (t.kind === 'claim') return t.claim.text;
  if (t.kind === 'event') return t.row.title;
  if (t.kind === 'person') return t.name;
  const r = await (
    await memory()
  ).db.query<{ title: string }>(`select title from keepers where id = $1`, [t.id]);
  return r.rows[0]?.title ?? '';
}

/** A clock time on a day, local, as an instant. */
function onDay(day: Day, time: string): string {
  const [h, m] = time.split(':').map(Number);
  return new Date(atHour(day, h).getTime() + m * 60_000).toISOString();
}

/** An item's due on record, for keeping its time when only the day moves. */
async function itemDue(id: string): Promise<{ at: Date | null; day: Day | null }> {
  const r = await (
    await memory()
  ).db.query<{ due: Date | null; due_day: string | null }>(
    `select due, due_day::text as due_day from keepers where id = $1`,
    [id]
  );
  const k = r.rows[0];
  return { at: k?.due ? new Date(k.due) : null, day: (k?.due_day as Day | null) ?? null };
}

const clockOf = (d: Date) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/**
 * The slot claim a checked tag makes on its target, or null when the tag does not fit it (a time
 * on a list item with no date, "took on" on an event): the fix is then a plain one.
 */
export async function slotOfTag(
  t: Target,
  tag: FixTag,
  base: Omit<NewClaim, 'subject' | 'slot' | 'value'>
): Promise<NewClaim | null> {
  if (t.kind === 'claim' || t.kind === 'person' || tag.kind === 'claim') return null;
  const make = <S extends keyof SlotValues>(subject: SubjectId, slot: S, value: SlotValues[S]) => ({
    ...base,
    subject,
    slot,
    value: value as NewClaim['value']
  });
  if (t.kind === 'event') {
    const r = t.row;
    const lasts = r.end ? Date.parse(r.end) - Date.parse(r.at) : 0;
    const startOn = (at: string) => {
      const end = lasts ? new Date(Date.parse(at) + lasts).toISOString() : undefined;
      return make(t.subject, 'event.start', end ? { at, end } : { at });
    };
    if (tag.kind === 'not-going') return make(t.subject, 'event.attending', { going: false });
    // A repeating event that stopped stops every week of it, by its series (eval 13: Maya's swim
    // came back after the user said she quit); a single one is off.
    if (tag.kind === 'stopped')
      return make(r.series ? `series:${r.series}` : t.subject, 'event.on', { on: false });
    if (tag.kind === 'time' && tag.time && !r.allDay)
      return startOn(onDay(dayOf(new Date(r.at)), tag.time));
    // A day with its own time moves an all-day event to that time too.
    if (tag.kind === 'day' && tag.day && tag.time) return startOn(onDay(tag.day, tag.time));
    if (tag.kind === 'day' && tag.day)
      return r.allDay
        ? make(t.subject, 'event.start', { day: tag.day })
        : startOn(onDay(tag.day, clockOf(new Date(r.at))));
    return null;
  }
  // New words for an item whose words carried the wrong fact (eval 14, Bron: "Take Hiace in").
  if (tag.kind === 'title')
    return tag.title ? make(t.subject, 'item.summary', { summary: tag.title }) : null;
  if (tag.kind === 'done') return make(t.subject, 'item.status', { status: 'done' });
  if (tag.kind === 'not-going' || tag.kind === 'stopped')
    return make(t.subject, 'item.status', { status: 'dismissed' });
  if (tag.kind === 'took-on') return make(t.subject, 'item.owner', { owner: 'you' });
  if (tag.kind === 'day' && tag.day && tag.time)
    return make(t.subject, 'item.due', { due: { at: onDay(tag.day, tag.time) } });
  const due = await itemDue(t.id);
  if (tag.kind === 'day' && tag.day)
    return make(t.subject, 'item.due', {
      due: due.at ? { at: onDay(tag.day, clockOf(due.at)) } : { day: tag.day }
    });
  if (tag.kind === 'time' && tag.time) {
    const day = due.at ? dayOf(due.at) : due.day;
    return day ? make(t.subject, 'item.due', { due: { at: onDay(day, tag.time) } }) : null;
  }
  return null;
}

/** One line a chat's note fixes, as bound: its target and the tag's detail for it. */
export interface Fix {
  target: Target;
  tag: FixTag;
}

/** "Did you mean X or Y?": the user's unbound claim and the targets to pick from. */
export interface Asking {
  claim: ClaimId;
  options: { ref: string; label: string }[];
}

/** A target as a ref a press sends back. */
export const refOf = (t: Target): string =>
  t.kind === 'claim' ? `claim:${t.claim.id}` : t.subject;

/**
 * A chat's note that fixes lines, as one action: the user's told claim (their words) replaces
 * each prose claim it names; each list item or event gets the slot claim its tag makes, or the
 * told claim names it when the tag says no more. With nothing to bind and options to give, the
 * told claim is kept unbound (`unsure`) and Uuli asks which one was meant. `doubted` (a line
 * plainly says otherwise, `[doubts n]`): every claim is kept `tentative`, so it settles nothing
 * and replaces nothing; a slot it names opens with both sides until the user answers.
 */
export async function chatFix(
  words: string,
  fixes: readonly Fix[],
  opts: {
    ask?: readonly Target[];
    now?: Date;
    handle?: string;
    evidence?: EventId[];
    doubted?: boolean;
    /** The user's own words it rests on, as typed, kept as the claim's words; else `words`. */
    words?: string;
    /**
     * When the telling holds (the note's `holds`). The told claim keeps the window; each line it
     * replaces is kept for the days outside it (`holds.ts`), so it reads "until" that day.
     */
    holds?: Holds;
  } = {}
): Promise<{
  change: number | null;
  asking: Asking | null;
  refused: boolean;
  /** The claims it added, the told claim first. */
  added: ClaimId[];
}> {
  const said = words.trim();
  const base = {
    // Their telling as it was kept, never turned into a belief's words.
    text: asTyped(said),
    words: opts.words?.trim() || said,
    wordsBy: 'you' as const,
    source: 'you' as ClaimSource,
    force: opts.doubted ? ('tentative' as const) : ('settles' as const),
    bound: 'sure' as const
  };
  const prose = fixes.flatMap((f) => (f.target.kind === 'claim' ? [f.target.claim] : []));
  const ops: TruthOp[] = [];
  const about: string[] = [];
  for (const f of fixes) {
    if (f.target.kind === 'claim') continue;
    const slot = await slotOfTag(f.target, f.tag, base);
    if (slot) ops.push({ op: 'add', claim: slot });
    about.push(f.target.subject);
  }
  const subjects = [...new Set([...prose.flatMap((c) => [c.subject, ...c.about]), ...about])];
  const told: NewClaim = {
    ...base,
    subject: 'self',
    about: subjects.filter((s) => s !== 'self'),
    evidence: opts.evidence ?? [],
    handle: opts.handle ?? null,
    ...windowOf(opts.holds)
  };
  const asking = !fixes.length && (opts.ask?.length ?? 0) > 0;
  if (prose.length && !opts.doubted) {
    // The same text kept twice is one belief: a copy goes with the line it copies.
    const copies = await sameText(prose);
    const [first, ...rest] = prose;
    ops.unshift(
      {
        op: 'supersede',
        target: first.id,
        also: [...rest, ...copies].map((c) => c.id),
        claim: told
      },
      // Each replaced line still holds on the days outside the telling's window.
      ...prose
        .flatMap((c) => aroundWindow(c, opts.holds))
        .map((claim): TruthOp => ({ op: 'add', claim }))
    );
  } else
    ops.unshift({
      op: 'add',
      claim: asking ? { ...told, bound: 'unsure', question: 'Did you mean this?' } : told
    });
  const done = await apply('chat-fix', ops, { now: opts.now });
  const claim = done.added[0];
  // A belief of Uuli's it replaced outright is written again from what the user said.
  if (prose.length && !opts.doubted && !opts.holds && !done.refused && done.change !== null)
    for (const c of prose) await rewriteAfter(c);
  if (!asking || !claim || done.refused)
    return {
      change: done.change,
      asking: null,
      refused: done.refused > 0,
      added: done.added
    };
  const options = await Promise.all(
    (opts.ask ?? []).map(async (t) => ({ ref: refOf(t), label: await labelOf(t) }))
  );
  return {
    change: done.change,
    asking: { claim, options: options.filter((o) => o.label) },
    refused: false,
    added: done.added
  };
}

/**
 * Whether a doubted note still asks: its told claim (the first of `claims`) is the user's,
 * tentative, and stands. False once they answered, either way; Undo of the answer asks again.
 */
export async function stillDoubted(claims: readonly string[]): Promise<boolean> {
  const first = claims.find((c) => c.startsWith('c:'));
  if (!first) return false;
  const [c] = await (await memory()).claims({ ids: [first] });
  return (
    !!c &&
    c.source === 'you' &&
    c.force === 'tentative' &&
    ['standing', 'contested'].includes(c.status)
  );
}

/**
 * "Still right?" answered on the line that doubted a note (`[doubts n]`). `lineRight`: the line
 * holds, so the note's tentative claims end; else the user's word stands, each claim kept again as
 * settling (same words, subject and handle). One action with its own Undo. `first` is the note's
 * told claim; the rest are the claims added with it.
 */
export async function answerDoubt(
  first: ClaimId,
  lineRight: boolean,
  now?: Date
): Promise<Applied> {
  const mem = await memory();
  const seq = await changeThatAdded(first);
  const r = seq
    ? await mem.db.query<{ undo: { added?: string[] } }>(
        `select undo from truth_changes where seq = $1`,
        [seq]
      )
    : null;
  const ids = r?.rows[0]?.undo.added?.length ? r.rows[0].undo.added : [first];
  const held = (await mem.claims({ ids, statuses: ['standing', 'contested'] })).filter(
    (c) => c.source === 'you' && c.force === 'tentative'
  );
  if (!held.length) throw new BindError(`Nothing doubted ${first}`);
  return apply(
    'still-right',
    held.map((c): TruthOp =>
      lineRight
        ? { op: 'end', target: c.id }
        : {
            op: 'supersede',
            target: c.id,
            claim: {
              subject: c.subject,
              about: c.about,
              slot: c.slot,
              value: c.value,
              text: c.text,
              words: c.words,
              wordsBy: c.wordsBy,
              source: 'you',
              force: 'settles',
              bound: c.bound,
              evidence: c.evidence,
              handle: c.handle ?? null
            }
          }
    ),
    { now }
  );
}

/**
 * The occurrence a picker offered (`<event id>@<start>`), or, when that exact occurrence is gone
 * (moved since it was offered, so its start and id changed), the same event's occurrence nearest
 * the old start.
 */
async function eventNamed(id: string): Promise<CalendarAheadRow | null> {
  const mem = await memory();
  const [exact] = await mem.calendarAhead({ ids: [id] });
  if (exact) return exact;
  const at = id.lastIndexOf('@');
  if (at <= 0) return null;
  const uid = id.slice(0, at);
  const was = Date.parse(id.slice(at + 1));
  const r = await mem.db.query<{ id: string }>(
    `select id from calendar_ahead where starts_with(id, $1)`,
    [`${uid}@`]
  );
  const ids = r.rows.map((x) => x.id).filter((x) => x.slice(0, x.lastIndexOf('@')) === uid);
  const rows = ids.length ? await mem.calendarAhead({ ids }) : [];
  const off = (row: CalendarAheadRow) =>
    Number.isNaN(was) ? 0 : Math.abs(Date.parse(row.at) - was);
  return rows.sort((a, b) => off(a) - off(b))[0] ?? null;
}

/**
 * The user picked which line their unbound claim meant: it is bound to that target, by id, as a
 * new action with its own Undo. A claim target is replaced by the user's word; a list item or an
 * event gets the user's word about it.
 */
export async function choose(asked: ClaimId, ref: string, now?: Date): Promise<Applied> {
  const c = await claimById(asked);
  if (!c || c.source !== 'you' || c.bound !== 'unsure')
    throw new BindError(`Nothing asked ${asked}`);
  const t = ref.startsWith('claim:')
    ? await claimById(ref.slice('claim:'.length)).then((x) =>
        x ? ({ kind: 'claim', claim: x } as Target) : null
      )
    : ref.startsWith('item:')
      ? await targetOf(`keeper:${ref.slice('item:'.length)}`)
      : ref.startsWith('event:')
        ? await eventNamed(ref.slice('event:'.length)).then((row) =>
            row ? ({ kind: 'event', subject: `event:${row.id}`, row } as Target) : null
          )
        : await targetOf(ref);
  if (!t) throw new BindError(`No such line ${ref}`);
  const claim: NewClaim = {
    subject: t.kind === 'claim' ? t.claim.subject : t.subject,
    about: t.kind === 'claim' ? t.claim.about : [],
    text: c.text,
    words: c.words,
    wordsBy: c.wordsBy,
    source: 'you',
    force: 'settles',
    bound: 'exact'
  };
  // The unbound claim gives way to the bound one; a prose target is replaced by it.
  return apply(
    'chose',
    [
      { op: 'retire', target: c.id },
      t.kind === 'claim' ? { op: 'supersede', target: t.claim.id, claim } : { op: 'add', claim }
    ],
    { now }
  );
}

/** "I'm not going" on one side of a clash: the user's word that they do not go, by id. */
export async function notGoing(t: Target, now?: Date): Promise<Applied> {
  if (t.kind === 'claim' || t.kind === 'person')
    throw new BindError('A clash side is an event or a list item');
  const base = {
    text:
      t.kind === 'event'
        ? `You are not going to ${t.row.title}.`
        : 'You are not going to this plan.',
    source: 'you' as ClaimSource,
    force: 'settles' as const,
    bound: 'exact' as const
  };
  return apply(
    'clash',
    [
      {
        op: 'add',
        claim:
          t.kind === 'event'
            ? { ...base, subject: t.subject, slot: 'event.attending', value: { going: false } }
            : { ...base, subject: t.subject, slot: 'item.status', value: { status: 'dismissed' } }
      }
    ],
    { now }
  );
}

/** The handle "Sorted" keeps its claim under: both sides' ids in one order, so either way finds it. */
export const clashHandle = (a: string, b: string): string => `clash:${[a, b].sort().join('+')}`;

/** "Sorted" on a clash: the user says the two can both stand, about both sides by id. */
export async function sorted(a: Target, b: Target, now?: Date): Promise<Applied> {
  const subject = (t: Target) => (t.kind === 'claim' ? t.claim.subject : t.subject);
  return apply(
    'clash',
    [
      {
        op: 'add',
        claim: {
          subject: subject(a),
          about: [subject(b)],
          text: 'You said these two times do not clash.',
          source: 'you',
          force: 'settles',
          bound: 'exact',
          // Found again by both sides' ids, so Home does not raise the pair again.
          handle: clashHandle(subject(a), subject(b))
        }
      }
    ],
    { now }
  );
}

/** Undo on any action above: everything it reached goes back. Null when nothing could. */
export const undoChange = (change: number, now?: Date) => undo(change, { now });

/** The newest action, not undone, that added this claim: what its Undo takes back. */
export async function changeThatAdded(claim: string): Promise<number | null> {
  const r = await (
    await memory()
  ).db.query<{ seq: string | number }>(
    `select seq from truth_changes where $1 = any(claims) and undoes is null and undone_at is null
       and undo->'added' ? $1
     order by seq desc limit 1`,
    [claim]
  );
  return r.rows[0] ? Number(r.rows[0].seq) : null;
}

/** A press or a pick that names nothing the truth layer holds. */
export class BindError extends Error {}

/** What Change… on a list item set, as the user's word: each field it changed is a slot claim. */
export interface ItemChange {
  due?: SlotValues['item.due']['due'];
  summary?: string | null;
  committed?: boolean | null;
  status?: 'open' | 'done' | 'dismissed' | null;
}

/**
 * Change… on one list item, bound by its id: the user's words about it, and a slot claim for each
 * field it set, as one action. Gives the change for Undo.
 */
export async function itemChanged(
  id: string,
  words: string,
  set: ItemChange,
  now?: Date
): Promise<number | null> {
  const subject = `item:${id}` as const;
  const base = {
    subject,
    words,
    wordsBy: 'you' as const,
    source: 'you' as ClaimSource,
    force: 'settles' as const,
    bound: 'exact' as const
  };
  const said = asTyped(words);
  const ops: TruthOp[] = [{ op: 'add', claim: { ...base, text: said } }];
  const slot = (claim: Omit<NewClaim, keyof typeof base | 'text'>) =>
    ops.push({ op: 'add', claim: { ...base, ...claim, text: said } });
  if (set.due !== undefined) slot({ slot: 'item.due', value: { due: set.due } });
  if (set.summary) slot({ slot: 'item.summary', value: { summary: set.summary } });
  if (set.committed === true) slot({ slot: 'item.owner', value: { owner: 'you' } });
  if (set.committed === false) slot({ slot: 'item.owner', value: { owner: 'them' } });
  if (set.status) slot({ slot: 'item.status', value: { status: set.status } });
  return (await apply('change', ops, { now })).change;
}

/**
 * A slot left open, answered on a card: the user's word sets it to `value`, by the subject's id.
 * One action, with Undo through its change.
 */
export async function settleSlot(
  subject: SubjectId,
  slot: Slot,
  value: JsonValue,
  now?: Date
): Promise<Applied> {
  return apply(
    'settle-slot',
    [
      {
        op: 'add',
        claim: {
          subject,
          slot,
          value,
          text: 'You settled this on a card.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ],
    { now }
  );
}

/**
 * "Forget it" on an open question: a list item is put away (dismissed), and an event is one the
 * user is not going to. By id, one action, with Undo.
 */
export async function forgetIt(subject: SubjectId, now?: Date): Promise<Applied> {
  if (subject.startsWith('item:'))
    return settleSlot(subject, 'item.status', { status: 'dismissed' }, now);
  if (subject.startsWith('event:') || subject.startsWith('series:'))
    return settleSlot(subject, 'event.attending', { going: false }, now);
  throw new BindError(`Nothing to forget on ${subject}`);
}

/**
 * The lines each of `ids` replaced, by the replacing claim's id: the `to` of each of its
 * `supersedes` links, in the order they were made. For "What you told Uuli" (`learned.ts`).
 */
export async function replacedBy(ids: string[]): Promise<Map<string, ClaimId[]>> {
  const out = new Map<string, ClaimId[]>();
  if (!ids.length) return out;
  const asked = new Set(ids);
  for (const l of await (await memory()).claimLinks({ ids, kinds: ['supersedes'] })) {
    if (!asked.has(l.from)) continue;
    out.set(l.from, [...(out.get(l.from) ?? []), l.to]);
  }
  return out;
}
