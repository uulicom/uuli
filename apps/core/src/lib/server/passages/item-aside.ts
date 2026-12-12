// Where a message stands on the user's list, said in its passage's head
// (docs/decisions/2026-12-09_a-line-on-your-list-says-where-it-stands.md). A message that is a list
// item's evidence carries the item's state and day as its aside: "their list [L1]: open, they said
// they would, due Thu 10 Dec, 2 days ahead", or "their list [L2]: done 3 Dec". So an AI reading a
// promise reads it as a promise, not as something done. The words come from the one reader
// (`sectionOf`, worded by `sectionLead`), so every prompt says an item the same way.
import { dateWords, dayOf, daysBetween, dueDay, type Day, type ItemAnswer } from '@uuli/contract';
import { changedAt, sectionOf, stateOf, type StateRow } from '#lib/keepers/item-state.ts';
import { sectionLead } from '../recall/truth-lines.ts';
import { listRows } from '../truth/list.ts';
import { sayDue } from '../truth/say.ts';

/** A list item as its evidence's aside reads it: its state's fields, its id and its evidence. */
export interface EvidenceItem extends StateRow {
  id: string;
  /** The messages it was read from, by message id (a passage's id without `msg:`). */
  evidence: readonly string[];
  found: string | Date;
  history?: readonly { change: string; at: string; answer?: ItemAnswer }[];
}

/** What an evidence line carries: its aside, the item it is about, its tag and whether it is open. */
export interface ItemAside {
  aside: string;
  item: string;
  /** The item's tag without brackets ("L1"), or "" with none. */
  tag: string;
  open: boolean;
}

/** How far a day is from today, in whole days: "today", "2 days ahead", "1 day past". */
export function daysFrom(day: Day, now: Date): string {
  const n = daysBetween(dayOf(now), day);
  if (n === 0) return 'today';
  const days = `${Math.abs(n)} ${Math.abs(n) === 1 ? 'day' : 'days'}`;
  return n > 0 ? `${days} ahead` : `${days} past`;
}

/**
 * One item's aside, with its tag ("[L1]") when it has one. Open: where it sits by `sectionOf`,
 * worded as every prompt words it, then its due with how far that is from today. Closed: done or
 * dropped, with the day it last changed. Names are left out: the passage already says who wrote
 * it, and the gate names people.
 */
export function itemAside(k: EvidenceItem, now: Date, tag = ''): string {
  const state = stateOf(k);
  const head = `their list${tag ? ` ${tag}` : ''}`;
  if (state.status !== 'open')
    return `${head}: ${state.status} ${dateWords(dayOf(changedAt(k)), now)}`;
  const lead = sectionLead(
    {
      section: sectionOf({ ...state, kind: k.kind }),
      kind: k.kind,
      answer: state.answer,
      holder: state.holder,
      who: null
    },
    () => 'them'
  );
  const due = state.due
    ? `, due ${sayDue(state.due, now)}, ${daysFrom(dueDay(state.due), now)}`
    : '';
  return `${head}: open, ${lead.charAt(0).toLowerCase()}${lead.slice(1)}${due}`;
}

/**
 * Each evidence message's aside, by passage id (`msg:<id>`). A message that is evidence for more
 * than one item says the one that is open, else the one that changed last: one aside a line.
 * `tagOf` gives the item's tag, so a truth can cite the item by id; only an item that has a line
 * among `among` (passage ids), when given, is tagged.
 */
export function asidesOf(
  items: readonly EvidenceItem[],
  now: Date,
  tagOf: (item: string) => string = () => '',
  among?: ReadonlySet<string>
): Map<string, ItemAside> {
  const rank = (k: EvidenceItem) => [stateOf(k).status === 'open' ? 1 : 0, changedAt(k)];
  const best = new Map<string, EvidenceItem>();
  for (const k of items)
    for (const e of k.evidence) {
      if (among && !among.has(`msg:${e}`)) continue;
      const had = best.get(e);
      if (!had) best.set(e, k);
      else {
        const [a, b] = [rank(k), rank(had)];
        if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) best.set(e, k);
      }
    }
  const out = new Map<string, ItemAside>();
  const tags = new Map<string, string>();
  for (const [e, k] of best) {
    if (!tags.has(k.id)) tags.set(k.id, tagOf(k.id));
    const tag = tags.get(k.id)!;
    out.set(`msg:${e}`, {
      aside: itemAside(k, now, tag),
      item: k.id,
      tag: tag.replace(/[[\]]/g, ''),
      open: stateOf(k).status === 'open'
    });
  }
  return out;
}

/**
 * The list as it stands, read through the truth layer (`listRows`): a close or a move said since a
 * row was written counts. The newest rows, as Your list reads them.
 */
export const listedItems = (now: Date): Promise<EvidenceItem[]> =>
  listRows({ status: 'all' }, { now });

/** The listed items these passages are evidence for. Only message passages count. */
export function evidenceItems(
  listed: readonly EvidenceItem[],
  passageIds: readonly string[]
): EvidenceItem[] {
  const ids = new Set(
    passageIds.filter((p) => p.startsWith('msg:')).map((p) => p.slice('msg:'.length))
  );
  return ids.size ? listed.filter((k) => k.evidence.some((e) => ids.has(e))) : [];
}
