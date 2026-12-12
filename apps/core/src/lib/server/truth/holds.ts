// When a telling holds (round 2, Shape B): a line the user tells Uuli may say the day it starts
// ("from 1 December") or the day it ends ("this week only"). The new line keeps that window as its
// `validFrom` and `validTo`; the line it replaces is kept for the days outside it, so it shows
// "until 30 Nov", never "Replaced". Claims never change once written, so the old line's days are
// a copy of it with its own window, in the same action, with one Undo. Every reader that answers
// for a day reads `holdsOn`: before the new line's first day the old one is what a chat reads,
// from that day the new one. Nothing here reads words.
import { addDays, dayBounds, type Claim, type Day, type Holds } from '@uuli/contract';
import type { ClaimQuery } from '@uuli/memory';
import type { NewClaim } from './apply.ts';
import type { TruthRead } from './now.ts';

/** The first instant of a local day. */
const firstOf = (day: Day): string => dayBounds(day).from.toISOString();

/** The last instant of a local day: a line that holds until a day holds all of it. */
const lastOf = (day: Day): string => new Date(dayBounds(day).to.getTime() - 1).toISOString();

/** The window a telling's `holds` gives its own line, as the claim keeps it. */
export function windowOf(holds: Holds | undefined): {
  validFrom: string | null;
  validTo: string | null;
} {
  return {
    validFrom: holds?.from ? firstOf(holds.from) : null,
    validTo: holds?.until ? lastOf(holds.until) : null
  };
}

/** Whether a line holds at an instant: on or after its first day, and on or before its last. */
export function holdsOn(c: Pick<Claim, 'validFrom' | 'validTo'>, at: Date): boolean {
  const t = at.getTime();
  return (
    (!c.validFrom || Date.parse(c.validFrom) <= t) && (!c.validTo || t <= Date.parse(c.validTo))
  );
}

/** The lines among `claims` that hold at `at`. */
export const asOf = <T extends Pick<Claim, 'validFrom' | 'validTo'>>(
  claims: readonly T[],
  at: Date
): T[] => claims.filter((c) => holdsOn(c, at));

/**
 * The copies that keep an old line for the days outside a new line's window: one up to the day
 * before `from`, one from the day after `until`. None when the window has no edge: a telling with
 * no days replaces the old line outright. Each copy keeps the old line's words, writer, handle and
 * what it is about, so every reader finds it as the same line.
 */
export function aroundWindow(old: Claim, holds: Holds | undefined): NewClaim[] {
  if (holds?.replacesEntireClaim) return [];
  const copy = (window: { validFrom?: string | null; validTo?: string | null }): NewClaim => ({
    subject: old.subject,
    about: old.about,
    slot: old.slot,
    value: old.value,
    text: old.text,
    words: old.words,
    wordsBy: old.wordsBy,
    source: old.source,
    origin: old.origin,
    force: old.force,
    bound: old.bound,
    saidAt: old.saidAt,
    validFrom: window.validFrom ?? old.validFrom,
    validTo: window.validTo ?? old.validTo,
    confidence: old.confidence,
    evidence: old.evidence,
    receipts: old.receipts,
    handle: old.handle ?? null,
    keys: old.keys ?? null
  });
  const out: NewClaim[] = [];
  if (holds?.from) out.push(copy({ validTo: lastOf(addDays(holds.from, -1)) }));
  if (holds?.until) out.push(copy({ validFrom: firstOf(addDays(holds.until, 1)) }));
  return out;
}

/**
 * The claims standing at `at`, through the gate when given: what a chat reads for that day. A line
 * whose window has not begun, or has ended, is left out.
 */
export async function standingOn(
  q: Omit<ClaimQuery, 'statuses'>,
  at: Date,
  opts: TruthRead = {}
): Promise<Claim[]> {
  const { standing } = await import('./now.ts');
  return asOf(await standing(q, opts), at);
}
