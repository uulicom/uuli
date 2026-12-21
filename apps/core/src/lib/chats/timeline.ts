import { commandOnly } from './change-head.ts';
import { permitWait, type PermitAsk } from '../permits/types.ts';
import { sentTime, type ThreadLine } from './thread.ts';
import type { WorkSet } from './work.svelte.ts';

type Card = { id: string; key?: never; at: number } & (
  { change: WorkSet; trail?: ThreadLine['trail'] } | { permit: PermitAsk }
);

// Keep command summaries together between updates. Each session review stays in
// its own slot after approval. Folder permissions still apply to a whole group.
function slices(set: WorkSet, boundaries: number[]) {
  if (!set.items.length || set.asks?.length) return [set];
  const groups: WorkSet[] = [];
  let boundary = 0;
  let previousReview = false;
  for (const item of set.items) {
    const at = item.at ?? set.at;
    const review = set.mode === 'session' && !!item.why;
    const previous = groups.at(-1)?.items.at(-1);
    let split =
      previousReview || review || (!!previous && commandOnly(previous) !== commandOnly(item));
    while (boundary < boundaries.length && boundaries[boundary] <= Date.parse(at)) {
      boundary++;
      split = true;
    }
    if (!groups.length || split) groups.push({ ...set, at, items: [] });
    groups[groups.length - 1].items.push(item);
    previousReview = review;
  }
  if (groups.length > 1) for (const group of groups) group.partial = true;
  return groups;
}

// A file set starts live and ends attached to an answer. Keep its original time and key
// throughout, including when a refresh contains both copies. Never reorder the messages.
export function withCards(rows: ThreadLine[], live: WorkSet[] = [], asks: PermitAsk[] = []) {
  const result: (ThreadLine | Card)[] = [];
  const seen = new Set<string>();
  let start = 0;
  function insert(
    end: number,
    sets: WorkSet[],
    trail?: ThreadLine['trail'],
    pending: PermitAsk[] = []
  ) {
    const cards: Card[] = [];
    const boundaries = [
      ...rows.slice(start, end).map(sentTime),
      ...pending.map((p) => p.until - permitWait(p.local))
    ]
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    for (const change of sets) {
      if (seen.has(change.id)) continue;
      seen.add(change.id);
      for (const [index, part] of slices(change, boundaries).entries()) {
        const suffix = index ? '-' + part.items[0].id : '';
        cards.push({
          id: 'change-' + change.id + suffix,
          at: Date.parse(part.at),
          change: part,
          trail
        });
      }
    }
    for (const permit of pending)
      cards.push({
        id: 'permit-' + permit.id,
        at: permit.until - permitWait(permit.local),
        permit
      });
    cards.sort((a, b) => a.at - b.at);
    let next = 0;
    for (let i = start; i < end; i++) {
      const row = rows[i];
      // Keep the opening request first, even in old chats with missing timestamps.
      if (i > start || row.post)
        while (next < cards.length && cards[next].at < sentTime(row)) result.push(cards[next++]);
      result.push(row);
    }
    while (next < cards.length) result.push(cards[next++]);
  }
  for (const [i, row] of rows.entries()) {
    if (row.role !== 'uuli' || row.post) continue;
    insert(i, row.sets ?? [], row.trail);
    result.push(row);
    start = i + 1;
  }
  insert(rows.length, live, undefined, asks);
  return result;
}
