import type { Line } from './thread.ts';
import type { ChatActivity } from './progress.ts';
import type { WorkSet } from './work.svelte.ts';
import type { PermitAsk } from '../permits/types.ts';
import { chatStatus } from './activity.ts';
import { readAsksIn } from './read-asks.ts';

export const HUD_CHANNEL = 'uuli-hud';
export type HudChat = {
  id: string;
  title: string;
  status: 'running' | 'waiting' | 'blocked' | 'finished';
  reviews: number;
  workflow?: boolean;
  revision?: number;
  work?: ChatActivity['workApproval'];
};

// One choice per file, except when the folder must be approved first.
export function pendingFiles(sets: WorkSet[]) {
  return sets.flatMap((set) => {
    const items = set.items.filter((i) => i.state === 'waiting');
    if (!items.length) return [];
    if (set.asks?.length) return [{ ...set, items }];
    return items.map((item) => ({ ...set, items: [item] }));
  });
}

export function reviewsIn(lines: Line[], live: WorkSet[] = []) {
  const sets = new Map(
    [...lines.flatMap((l) => l.sets ?? []), ...live].map((set) => [set.id, set])
  );
  const files = pendingFiles([...sets.values()]);
  const folders = lines.flatMap((l) =>
    readAsksIn(l.trail)
      .filter((a) => !a.answer)
      .map((ask) => ({ line: l.id, ask }))
  );
  const notes = lines.flatMap((l) =>
    (l.noted ?? []).filter((n) => n.waiting).map((note) => ({ line: l.id, note }))
  );
  return { files, folders, notes, count: files.length + folders.length + notes.length };
}

// Only the sidebar's public title and counts cross between windows. No messages or approval codes.
export function hudChat(
  id: string,
  title: string,
  running: boolean,
  unread: boolean,
  lines: Line[] = [],
  active?: ChatActivity | null,
  permit = false,
  pull?: import('./pull-status.ts').PullState
): HudChat | undefined {
  const state = chatStatus(running, permit, unread, lines, active?.review, active?.blocked, pull);
  if (!state) return;
  const reviews =
    reviewsIn(lines).count + (active?.fileReviews ?? 0) + Number(!!active?.workApproval);
  const status =
    reviews || permit
      ? 'waiting'
      : state.group === 'Running'
        ? 'running'
        : state.group === 'Finished'
          ? 'finished'
          : 'blocked';
  return { id, title, status, reviews, revision: active?.fileRevision, work: active?.workApproval };
}

// A worker question already has its own decision in the HUD. Keep the parent
// review only when it has a separate gate, rework controls or another pause.
export function hudWorkflowParents(
  parents: string[],
  asks: Pick<PermitAsk, 'local'>[],
  runs: (parent: string) => { id: string; runstate: string }[]
) {
  const represented = new Set<string>();
  const covered = new Set<string>();
  for (const ask of asks) {
    const input = ask.local?.workflowInput;
    if (!input?.parent || input.rework) continue;
    represented.add(input.parent);
    covered.add(input.runId);
  }
  return new Set(
    parents.filter(
      (parent) =>
        !represented.has(parent) ||
        runs(parent).some(
          (run) =>
            !covered.has(run.id) &&
            [
              'needs_user',
              'waiting_alignment',
              'waiting_gate',
              'paused_quota',
              'interrupted'
            ].includes(run.runstate)
        )
    )
  );
}

export function hudCounts(rows: HudChat[], asks: Pick<PermitAsk, 'chat'>[]) {
  const counts = { running: 0, waiting: 0, blocked: 0, finished: 0, decisions: asks.length };
  const pending = new Set(asks.flatMap((a) => (a.chat ? [a.chat] : [])));
  for (const row of rows) {
    counts.decisions += row.reviews;
    if (pending.delete(row.id) || row.reviews) counts.waiting++;
    else if (row.status !== 'waiting') counts[row.status]++;
  }
  counts.waiting += pending.size;
  return counts;
}

// The native bridge carries a chat ID and a closed set of targets, never a URL.
export function activityTarget(target: unknown) {
  const review = typeof target === 'string' && /^review-run:([a-f0-9-]{36})$/.exec(target);
  if (review) return '/agents?tab=activity&run=' + review[1] + '&review=1';
  const match = typeof target === 'string' && /^activity(?::([a-f0-9-]{36}))?$/.exec(target);
  return match ? '/agents?tab=activity' + (match[1] ? '&run=' + match[1] : '') : undefined;
}
