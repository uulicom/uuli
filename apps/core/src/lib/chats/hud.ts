import type { SidebarRun } from './sidebar-runs.ts';
import type { Line } from './thread.ts';
import type { ChatActivity } from './progress.ts';
import type { WorkSet } from './work.svelte.ts';
import type { PermitAsk } from '../permits/types.ts';
import { AI_NAME, signInMessage } from './progress.ts';
import { claudeRecovery, isClaudeStop } from './claude-recovery.ts';
import { chatStatus } from './activity.ts';
import { readAsksIn } from './read-asks.ts';

export const HUD_CHANNEL = 'uuli-hud';
export type HudChat = {
  id: string;
  title: string;
  status: 'running' | 'waiting' | 'blocked' | 'finished';
  reviews: number;
  fileReviewIds?: string[];
  workflow?: boolean;
  round?: 'open' | 'closed';
  blocker?: { key: string; title: string; help: string };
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

export function reviewsIn(
  lines: Line[],
  live: WorkSet[] = [],
  asks: Pick<PermitAsk, 'local'>[] = []
) {
  const sets = new Map(
    [...lines.flatMap((l) => l.sets ?? []), ...live].map((set) => [set.id, set])
  );
  for (const ask of asks) if (ask.local?.fileReview) sets.delete(ask.local.fileReview.id);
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

// Only fixed recovery copy crosses windows. Never send a provider error, profile or notice ID.
function recovery(last: Line | undefined, label: string) {
  const trail = last?.trail;
  const used = trail?.steps?.find((step) => step.provider)?.provider;
  const cli = trail?.signIn?.cli ?? (used && last?.text === signInMessage(used) ? used : undefined);
  if (cli && Object.hasOwn(AI_NAME, cli))
    return {
      title: 'Sign in to ' + AI_NAME[cli],
      help: 'Open the chat to reconnect and retry your request.'
    };
  if (trail?.claudeStop && isClaudeStop(trail.claudeStop)) return claudeRecovery[trail.claudeStop];
  return {
    title: label === 'Interrupted' ? 'Reply interrupted' : label,
    help: 'Open the chat to see what happened and continue.'
  };
}

// A single child can host several attempts. Resolve its own task even when
// another worker in the same run is still waiting for a decision.
export function workerRound(
  id: string,
  run?: Pick<SidebarRun, 'runstate' | 'stages'>
): HudChat['round'] {
  if (!run) return;
  const tasks = run.stages.flatMap((s) => s.attempts).filter((a) => a.child === id);
  if (!tasks.length) return;
  const ended = ['completed', 'failed', 'cancelled'];
  return ended.includes(run.runstate) || tasks.every((t) => ended.includes(t.status))
    ? 'closed'
    : 'open';
}

// Transcript cards are history. A resume has a fresh incoming brief, and
// direct messages after the worker finishes have their own review lifecycle.
export function hudLines(lines: Line[], round: HudChat['round']) {
  if (!round) return lines;
  const brief = lines.findLastIndex(
    (l) => l.trail?.handoff?.direction === 'incoming' || l.trail?.internalPrompt
  );
  if (round === 'open') {
    const task = lines[brief]?.trail?.handoff?.taskId;
    if (!task) return lines.slice(Math.max(0, brief));
    // A retry of the same task can still own its checkout and file approvals.
    const start = lines.findIndex(
      (l) => l.trail?.handoff?.direction === 'incoming' && l.trail.handoff.taskId === task
    );
    if (start < 0 || start === brief) return lines.slice(brief);
    const files = lines.slice(start, brief).flatMap((l) => l.sets ?? []);
    return [
      { ...lines[brief], sets: [...files, ...(lines[brief].sets ?? [])] },
      ...lines.slice(brief + 1)
    ];
  }
  const followUp = lines.findIndex(
    (l, i) => i > brief && l.role === 'you' && !l.trail?.internalPrompt
  );
  return followUp < 0 ? [] : lines.slice(followUp);
}

export function hudChat(
  id: string,
  title: string,
  running: boolean,
  unread: boolean,
  lines: Line[] = [],
  active?: ChatActivity | null,
  permit = false,
  pull?: import('./pull-status.ts').PullState,
  round?: HudChat['round']
): HudChat | undefined {
  lines = hudLines(lines, round);
  if (round === 'closed' && !running && !lines.length) {
    active = undefined;
    if (unread && !permit && !pull) return { id, title, status: 'finished', reviews: 0 };
  }
  const last = lines.at(-1);
  // Reading a failed reply doesn't fix it. A retry or a new last line supersedes it.
  const unresolved = !!(
    last &&
    !last.trail?.stopped &&
    (last.failed ||
      last.trail?.blocked ||
      last.blocked ||
      last.trail?.signIn ||
      last.trail?.claudeStop)
  );
  const state =
    chatStatus(
      running,
      permit,
      unread || unresolved,
      lines,
      active?.review,
      active?.blocked,
      pull
    ) ?? (unresolved ? { group: 'Needs you', label: 'Blocked' } : undefined);
  if (!state) return;
  const saved = reviewsIn(lines);
  const fileReviewIds = [...saved.files.map((set) => set.id), ...(active?.fileReviewIds ?? [])];
  const reviews = saved.count + (active?.fileReviews ?? 0) + Number(!!active?.workApproval);
  const status =
    reviews || permit
      ? 'waiting'
      : state.group === 'Running'
        ? 'running'
        : state.group === 'Finished'
          ? 'finished'
          : 'blocked';
  const blocked = status === 'blocked' || (unresolved && !running && !permit && !reviews);
  const blocker = blocked
    ? {
        key: JSON.stringify([id, active?.started ?? last?.id, state.label, pull]),
        ...recovery(
          running || !unresolved ? undefined : last,
          state.group === 'Needs you' ? state.label : 'Blocked'
        )
      }
    : undefined;
  return {
    id,
    title,
    status: blocked ? 'blocked' : status,
    ...(blocker && { blocker }),
    reviews,
    ...(fileReviewIds.length ? { fileReviewIds } : {}),
    ...(round && { round }),
    revision: active?.fileRevision,
    work: active?.workApproval
  };
}

export function ownsWorkflowInput(
  ticket: { id: string; version: number; child: string },
  asks: Pick<PermitAsk, 'local' | 'chat'>[],
  shownIn?: string | null
) {
  return (
    !!shownIn &&
    shownIn === ticket.child &&
    asks.some((ask) => {
      const input = ask.local?.workflowInput;
      return ask.chat === shownIn && input?.runId === ticket.id && input.version === ticket.version;
    })
  );
}

// A worker question already has its own decision in the HUD. Keep the parent
// review only when it has a separate gate or another pause.
export function hudWorkflowParents(
  parents: string[],
  asks: Pick<PermitAsk, 'local'>[],
  runs: (parent: string) => { id: string; runstate: string }[]
) {
  const represented = new Set<string>();
  const covered = new Set<string>();
  for (const ask of asks) {
    const input = ask.local?.workflowInput;
    if (!input?.parent) continue;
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

type Pending = Pick<PermitAsk, 'chat' | 'local'>;
export function remainingReviews(row: HudChat, asks: Pending[]) {
  const represented = new Set(
    asks.filter((a) => a.chat === row.id).map((a) => a.local?.fileReview?.id)
  );
  return row.reviews - (row.fileReviewIds?.filter((id) => represented.has(id)).length ?? 0);
}

export function hudCounts(rows: HudChat[], asks: Pending[]) {
  const counts = { running: 0, waiting: 0, blocked: 0, finished: 0, decisions: asks.length };
  const pending = new Set(asks.flatMap((a) => (a.chat ? [a.chat] : [])));
  for (const row of rows) {
    counts.decisions += remainingReviews(row, asks);
    if (row.blocker && !pending.has(row.id) && !row.reviews) counts.decisions++;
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
