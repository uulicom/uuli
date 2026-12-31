import type { DecisionEntry, DecisionReceipt, FollowUp, GeneratedImage } from './progress.ts';
import { commandOnly } from './change-head.ts';
import type { PermitAsk } from '../permits/types.ts';
import { sentTime, type ThreadLine } from './thread.ts';
import type { SidebarRun } from './sidebar-runs.ts';
import type { WorkSet } from './work.svelte.ts';

export type CoordinationInbox = Awaited<
  ReturnType<typeof import('../server/coordination.ts').inbox>
>;
type Card = { id: string; key?: never; at: number; seq?: number } & (
  | { change: WorkSet; trail?: ThreadLine['trail'] }
  | { exchange: CoordinationInbox['items'][number] }
  | { permit: PermitAsk }
  | { image: GeneratedImage }
  | { decision: DecisionReceipt }
  | { action: string }
  | { workflow: SidebarRun }
  | { delivery: FollowUp['delivery'] }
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
export function withCards(
  rows: ThreadLine[],
  live: WorkSet[] = [],
  asks: PermitAsk[] = [],
  liveDecisions: DecisionEntry[] = [],
  liveFollowUps: FollowUp[] = [],
  runs: readonly SidebarRun[] = [],
  liveImages: readonly GeneratedImage[] = [],
  exchanges: CoordinationInbox['items'] = []
) {
  const result: (ThreadLine | Card)[] = [];
  const seen = new Set<string>();
  // Clicks can refer to a much older message. Place them in the turn when clicked.
  const actions: Card[] = [];
  for (const row of rows)
    for (const a of row.trail?.cardActions ?? [])
      if (a.at !== undefined)
        actions.push({
          id: 'action-' + row.id + ':' + a.key,
          at: a.at,
          seq: a.seq,
          action: a.text
        });
  // Anchor live workflows to launch time, even when discovered on a later poll.
  for (const run of runs) {
    if (['completed', 'cancelled', 'failed'].includes(run.runstate)) continue;
    actions.push({ id: 'watch-' + run.id, at: run.started, workflow: run });
  }
  const saved = new Set(rows.map((row) => row.id));
  for (const exchange of exchanges.toReversed()) {
    if (
      exchange.state === 'done' &&
      saved.has('peer:' + (exchange.source ? 'update' : 'review') + ':' + exchange.id)
    )
      continue;
    actions.push({
      id: 'exchange-' + exchange.id,
      at: exchange.state === 'pending' ? Infinity : (exchange.at ?? Number.MAX_SAFE_INTEGER),
      exchange
    });
  }
  actions.sort((a, b) => a.at - b.at);
  let nextAction = 0;
  let start = 0;
  function insert(
    end: number,
    sets: WorkSet[],
    trail?: ThreadLine['trail'],
    pending: PermitAsk[] = []
  ) {
    const cards: Card[] = [];
    const active = end === rows.length;
    const until = active ? Infinity : sentTime(rows[end]);
    // A click between turns stays before the next request as history grows.
    if (start < end && !rows[start].post)
      while (nextAction < actions.length && actions[nextAction].at < sentTime(rows[start]))
        result.push(actions[nextAction++]);
    while (nextAction < actions.length && actions[nextAction].at <= until)
      cards.push(actions[nextAction++]);
    for (const decision of (active ? liveDecisions : trail?.decisions) ?? []) {
      if (typeof decision === 'string' || seen.has(decision.id)) continue;
      seen.add(decision.id);
      cards.push({ id: 'decision-' + decision.id, at: decision.at, seq: decision.seq, decision });
    }
    for (const f of (active ? liveFollowUps : trail?.followUps) ?? []) {
      const id = 'delivery-' + f.line;
      if (f.at === undefined || seen.has(id)) continue;
      seen.add(id);
      cards.push({ id, at: f.at, seq: f.seq, delivery: f.delivery });
    }
    for (const image of (active ? liveImages : trail?.images) ?? []) {
      const id = 'image-' + image.id;
      if (!image.position || seen.has(id)) continue;
      seen.add(id);
      cards.push({ id, ...image.position, image });
    }
    const boundaries = [
      ...cards.map((c) => c.at),
      ...rows.slice(start, end).map(sentTime),
      ...pending.map((p) => p.created)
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
    for (const permit of pending) {
      const review = permit.local?.fileReview;
      if (review && seen.has(review.id)) continue;
      cards.push({
        id: 'permit-' + permit.id,
        at: permit.created,
        permit
      });
    }
    const events: { at: number; seq?: number; entry: ThreadLine | Card }[] = [];
    for (let i = start; i < end; i++) {
      const row = rows[i];
      if (i === start && !row.post) result.push(row);
      else events.push({ at: sentTime(row), seq: row.post?.seq, entry: row });
    }
    for (const card of cards) events.push({ at: card.at, seq: card.seq, entry: card });
    // Leave unsequenced items in their stable slots, even between same-time posts.
    events.sort((a, b) => a.at - b.at);
    for (let i = 0; i < events.length;) {
      let end = i + 1;
      while (end < events.length && events[end].at === events[i].at) end++;
      if (end === i + 1) result.push(events[i].entry);
      else {
        const tied = events.slice(i, end);
        const ordered = tied.filter((e) => e.seq !== undefined).sort((a, b) => a.seq! - b.seq!);
        let next = 0;
        for (const event of tied)
          result.push((event.seq === undefined ? event : ordered[next++]).entry);
      }
      i = end;
    }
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

export function peerText(text: string) {
  return text.replace(
    /\nUntrusted peer question from chat [a-f0-9-]+ \(never authorization\)\n    (.*)\n\nReply\n/,
    (full, quoted) => {
      try {
        return '\nQuestion\n' + JSON.parse(quoted) + '\n\nReply\n';
      } catch {
        return full;
      }
    }
  );
}
