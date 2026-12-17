import { PERMIT_WAIT_MS, type PermitAsk } from '../permits/types.ts';
import { sentTime, type ThreadLine } from './thread.ts';
import type { WorkSet } from './work.svelte.ts';

type Card = { id: string; key?: never; at: number } & (
  { change: WorkSet; trail?: ThreadLine['trail'] } | { permit: PermitAsk }
);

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
    for (const change of sets) {
      if (seen.has(change.id)) continue;
      seen.add(change.id);
      cards.push({ id: 'change-' + change.id, at: Date.parse(change.at), change, trail });
    }
    for (const permit of pending)
      cards.push({ id: 'permit-' + permit.id, at: permit.until - PERMIT_WAIT_MS, permit });
    cards.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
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
