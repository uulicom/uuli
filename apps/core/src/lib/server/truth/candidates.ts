// What a correction may be about, when the chat had no numbered line for it
// (docs/decisions/2026-12-07_one-truth-layer.md, "When there is no line to name"). The user's words
// are compared by meaning, on this Mac, with what Uuli holds that a correction can name: events in
// the coming weeks, open list items, the user's standing claims and the people Uuli met. The few
// nearest only make a shortlist (`CANDIDATE_FLOOR`): the AI is given them as numbered lines, and
// its `fixes` names the one meant by number. Nothing here binds, asks or picks: a pick is the
// AI's (`note.against`) or the person's press, by id. Never by shared words.
import { clock, dayOf, weekdayOf, type Claim } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { embed, similarity } from '@uuli/models';
import type { Gate } from '../gate/index.ts';
import { rejectedTexts, sameTextKey } from './held-about.ts';
import { claimVectors } from './near.ts';
import { agenda, items, standing, type EventNow, type ItemNow } from './now.ts';

/** How far ahead events are looked for: the next several weeks. */
export const CANDIDATE_DAYS = 28;
/**
 * How close in meaning a candidate must be to be offered at all: below it, plainly unrelated. It
 * only proposes lines to the AI. Its table: `test/floors/candidates.ts`.
 */
export const CANDIDATE_FLOOR = 0.55;
/**
 * How far below the best a candidate may score and still be offered beside it. The best is not
 * always the one meant ("Thursday's game" is nearest a Thursday lunch, then futsal), so the user
 * picks from the few at the top.
 */
export const CANDIDATE_MARGIN = 0.08;
/** How many candidates are offered. */
export const CANDIDATES_MAX = 3;
/** One thing a correction may be about, as a ref `targetOf` reads and a chat keeps. */
export interface FixCandidate {
  /** `event:<id>`, `item:<id>`, `claim:<id>` or `person:<node id>`. */
  ref: string;
  kind: 'event' | 'item' | 'claim' | 'person';
  /** What it shows as on the user's own screen. */
  label: string;
  /** Its meaning's closeness to the user's words, on the English model's scale. */
  score: number;
  /** A line the user told Uuli themselves (an earlier note or correction). */
  mine?: boolean;
}

const DAY_MS = 86_400_000;

/** A claim a correction can name as itself: prose about the user, a person or a topic. */
const namable = (c: Claim): boolean =>
  c.slot === null &&
  c.bound !== 'unsure' &&
  !c.handle?.startsWith('headline:') &&
  !/^(item|event|series):/.test(c.subject);

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * What an event is compared as: its title with its weekday and time ("Futsal league, Thursday
 * 7 PM"), so "Thursday's game is at 8:30 now, not 7" finds it. Only compared, never shown.
 */
function eventMeaning(e: EventNow): string {
  const day = WEEKDAYS[weekdayOf(e.day ?? dayOf(new Date(e.at)))];
  return `${e.title}, ${day}${e.allDay ? '' : ` ${clock(new Date(e.at))}`}`;
}

/** What a list item is compared as: its title, with the weekday it is due when it has one. */
function itemMeaning(i: ItemNow): string {
  if (!i.due) return i.title;
  const day = 'day' in i.due ? i.due.day : dayOf(new Date(i.due.at));
  return `${i.title}, ${WEEKDAYS[weekdayOf(day)]}`;
}

/** The soonest occurrence of each repeating event: a weekly class is one candidate. */
function soonestEach(events: EventNow[]): EventNow[] {
  const seen = new Set<string>();
  return events.filter((e) => {
    const key = e.series ?? `title:${e.title}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The few things nearest in meaning to what the user said (`said`: their message, the note the
 * AI wrote for it), best first: those at `CANDIDATE_FLOOR` or more and within `CANDIDATE_MARGIN`
 * of the best, at most `limit`. Through `gate` when given, so what the rules hold is never
 * proposed. `people` adds the people Uuli met (for the "Did you mean" buttons; a chat's lines get
 * people from recall). Empty when nothing is near; throws when meaning cannot be read.
 */
export async function fixCandidates(
  said: readonly string[],
  opts: { now?: Date; gate?: Gate; limit?: number; people?: boolean } = {}
): Promise<FixCandidate[]> {
  const ranked = (await scoredCandidates(said, opts)).filter((f) => f.score >= CANDIDATE_FLOOR);
  const top = ranked[0]?.score ?? 0;
  // Two that read the same on the screen are one choice: the nearer is offered.
  const shown = new Set<string>();
  return ranked
    .filter((f) => f.score >= top - CANDIDATE_MARGIN)
    .filter((f) => {
      const label = f.label.trim().toLowerCase();
      if (shown.has(label)) return false;
      shown.add(label);
      return true;
    })
    .slice(0, opts.limit ?? CANDIDATES_MAX);
}

/**
 * Every candidate with its score, best first, each ref once: `fixCandidates` before its floor.
 */
export async function scoredCandidates(
  said: readonly string[],
  opts: { now?: Date; gate?: Gate; people?: boolean } = {}
): Promise<FixCandidate[]> {
  const words = said.map((s) => s.trim()).filter(Boolean);
  if (!words.length) return [];
  const now = opts.now ?? new Date();
  const read = { now, ...(opts.gate ? { gate: opts.gate } : {}) };
  const mem = await memory();
  const [queries, ahead, open, claims] = await Promise.all([
    embed(words, { query: true }),
    agenda(now, new Date(now.getTime() + CANDIDATE_DAYS * DAY_MS), read),
    items({ open: true }, read),
    standing({ slots: [null] }, read)
  ]);
  const near = (v: number[] | null | undefined) =>
    v?.length ? Math.max(...queries.map((q) => similarity(q, v))) : -Infinity;

  const events = soonestEach(
    ahead.entries.filter((e): e is EventNow => e.kind === 'event' && !!e.title && e.on)
  );
  const its = new Map<string, ItemNow>();
  for (const i of [...ahead.entries.filter((e): e is ItemNow => e.kind === 'item'), ...open])
    if (i.title) its.set(i.id, i);
  const titled = [
    ...events.map((e) => ({
      ref: e.ref,
      kind: 'event' as const,
      label: e.title!,
      meaning: eventMeaning(e)
    })),
    ...[...its.values()].map((i) => ({
      ref: i.ref,
      kind: 'item' as const,
      label: i.title,
      meaning: itemMeaning(i)
    }))
  ];
  const vectors = titled.length ? await embed(titled.map((t) => t.meaning)) : [];
  const found: FixCandidate[] = titled.map(({ meaning: _, ...t }, i) => ({
    ...t,
    score: near(vectors[i])
  }));

  // A text the user said is not right is never proposed again, in any copy.
  const rejected = await rejectedTexts();
  const prose = claims.filter((c) => namable(c) && !rejected.has(sameTextKey(c.text)));
  const claimVecs = await claimVectors(prose);
  for (const c of prose)
    found.push({
      ref: `claim:${c.id}`,
      kind: 'claim',
      label: c.text,
      score: near(claimVecs.get(c.id)),
      ...(c.source === 'you' ? { mine: true } : {})
    });

  if (opts.people)
    for (const q of queries)
      for (const h of await mem.search(q, { types: ['entity'], limit: 8 })) {
        if (h.facts.kind !== 'person') continue;
        const kept = opts.gate ? await opts.gate.keep([{ text: h.label }]) : [h];
        if (kept.length)
          found.push({ ref: `person:${h.id}`, kind: 'person', label: h.label, score: h.score });
      }

  const best = new Map<string, FixCandidate>();
  for (const f of found) if ((best.get(f.ref)?.score ?? -Infinity) < f.score) best.set(f.ref, f);
  return [...best.values()].sort((a, b) => b.score - a.score);
}
