// What Uuli holds about a person or a line, by id (round 2, Shape B): the truth layer's half of
// bearing (`live/bearing.ts`). Every read of the truth tables stays in this folder
// (`test/one-reader.test.ts`). Nothing here reads words: a person is their subject ids, a line is
// its claim id, and two claims are one belief only when their text is the same, letter for letter
// once case and marks are set aside.
import type { Claim, ClaimId } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { normalized } from './findings.ts';
import {
  items,
  occurrences,
  standing,
  type EventNow,
  type ItemNow,
  type TruthRead
} from './now.ts';

/** What Uuli holds about some subject ids, as it stands. */
export interface HeldAbout {
  /** Open list items with one of the ids as their person (`keepers.person`). */
  items: ItemNow[];
  /** Standing prose claims with one of the ids as subject or in `about`: told lines and beliefs. */
  claims: Claim[];
  /** The next occurrence of each event those items are on, and events a claim about them names. */
  events: EventNow[];
}

/** A claim that is a belief of Uuli's: prose a writer formed, not a topic's keywords or the headline. */
export const isBelief = (c: Claim): boolean =>
  c.source.startsWith('uuli.') &&
  c.slot === null &&
  !c.subject.startsWith('topic:') &&
  !c.handle?.startsWith('headline:');

/** A line the user told Uuli: their own prose claim. */
export const isTold = (c: Claim): boolean => c.source === 'you' && c.slot === null;

/** The form two claims' texts are compared in: one belief when equal. */
export const sameTextKey = (text: string): string => normalized(text);

/**
 * Everything Uuli holds about these subject ids (a person's Memory nodes and the id their name
 * gives): open items that are theirs, standing prose about them, and the events those items are on.
 * `names`: whether an item's `who` (a name with no person id yet) is this person, by the one name
 * matcher the caller holds.
 */
export async function heldAbout(
  subjects: readonly string[],
  opts: TruthRead & { names?: (who: string) => boolean } = {}
): Promise<HeldAbout> {
  if (!subjects.length) return { items: [], claims: [], events: [] };
  const mem = await memory();
  const now = opts.now ?? new Date();
  const read: TruthRead = opts.gate ? { gate: opts.gate } : {};
  const theirs = (
    await mem.db.query<{ id: string }>(
      `select id from keepers where status in ('open', 'maybe-changed') and person = any($1::text[])`,
      [[...subjects]]
    )
  ).rows.map((r) => r.id);
  const open = await items({ open: true }, read);
  const mine = new Set(theirs);
  const found = open.filter(
    (i) =>
      i.status === 'open' &&
      (mine.has(i.id) || (!!opts.names && [i.who, i.holder].some((w) => !!w && opts.names!(w))))
  );
  const claims = (await standing({ touching: [...subjects], slots: [null] }, read)).filter(
    (c) => c.status === 'standing' && (isBelief(c) || isTold(c))
  );
  const refs = found.length
    ? (
        await mem.db.query<{ event_ref: string | null }>(
          `select event_ref from keepers where id = any($1::text[]) and event_ref is not null`,
          [found.map((i) => i.id)]
        )
      ).rows.flatMap((r) => (r.event_ref ? [r.event_ref] : []))
    : [];
  const named = [
    ...new Set(
      claims.flatMap((c) =>
        [c.subject, ...c.about].filter((s) => s.startsWith('event:')).map((s) => s.slice(6))
      )
    )
  ];
  const next = refs.length
    ? (
        await mem.db.query<{ id: string }>(
          `select distinct on (split_part(id, '@', 1)) id from calendar_ahead
            where split_part(id, '@', 1) = any($1::text[]) and at >= $2
            order by split_part(id, '@', 1), at`,
          [refs, now.toISOString()]
        )
      ).rows.map((r) => r.id)
    : [];
  const events = await occurrences({ ids: [...new Set([...next, ...named])] }, read);
  return { items: found, claims, events };
}

/**
 * Standing prose claims with the same text as any of `claims`, apart from those claims: the same
 * belief kept twice (a reveal line and the Mirror's copy of it). Correcting one corrects all.
 */
export async function sameText(claims: readonly Claim[]): Promise<Claim[]> {
  const keys = new Set(claims.map((c) => sameTextKey(c.text)).filter(Boolean));
  if (!keys.size) return [];
  const ids = new Set<string>(claims.map((c) => c.id));
  return (
    await (await memory()).claims({ statuses: ['standing', 'contested'], slots: [null] })
  ).filter((c) => !ids.has(c.id) && keys.has(sameTextKey(c.text)));
}

/**
 * The texts the user said are not right, in compared form: every claim the user's own word
 * replaced, while that word stands, unless a copy of it still holds on some days (a telling with a
 * window keeps the old line for the days outside it, `holds.ts`). A text here is never asked about
 * again, in any copy, under any handle.
 */
export async function rejectedTexts(): Promise<Set<string>> {
  const mem = await memory();
  const r = await mem.db.query<{ text: string }>(
    `select distinct c.text from claims c
       join claim_links l on l.to_id = c.id and l.kind = 'supersedes'
       join claims y on y.id = l.from_id and y.source = 'you'
                     and y.status in ('standing', 'contested')
      where c.status = 'superseded' and c.slot is null`
  );
  const dated = await mem.db.query<{ text: string }>(
    `select text from claims where status in ('standing', 'contested') and slot is null
        and (valid_to is not null or valid_from > said_at)`
  );
  const kept = new Set(dated.rows.map((x) => sameTextKey(x.text)));
  return new Set(r.rows.map((x) => sameTextKey(x.text)).filter((k) => k && !kept.has(k)));
}

/** The claims among `claims` whose text the user said is not right. */
export async function notRejected<T extends Pick<Claim, 'text'>>(
  claims: readonly T[]
): Promise<T[]> {
  if (!claims.length) return [];
  const no = await rejectedTexts();
  return claims.filter((c) => !no.has(sameTextKey(c.text)));
}

/** Claims by id, standing or open, for lines a turn numbered. */
export async function claimsStanding(ids: readonly string[]): Promise<Claim[]> {
  const real = ids.filter((id): id is ClaimId => id.startsWith('c:'));
  return real.length
    ? (await memory()).claims({ ids: real, statuses: ['standing', 'contested'] })
    : [];
}
