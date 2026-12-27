import { watching, pullLabels, type PullState } from './pull-status.ts';
import { runBadge, type SidebarRun } from './sidebar-runs.ts';
import type { Line } from './thread.ts';
import type { ChatActivity } from './progress.ts';

// A missing count means the row is still loading. Never hide it on that basis.
export function hasStoredActivity(row: {
  retained?: boolean;
  title_renamed?: boolean;
  count?: number;
}) {
  return row.retained === true || row.title_renamed === true || row.count !== 0;
}

export const groups = ['Needs you', 'Running', 'Finished'] as const;
export type Group = (typeof groups)[number];

export type ChatStatus = {
  group: Group;
  label: string;
  icon: 'chat' | 'alert' | 'check' | 'clock' | 'pause' | 'key';
  duration?: number;
};

export function chatStatus(
  running: boolean,
  permission: boolean | 'question',
  unread: boolean,
  lines: readonly Line[] = [],
  review = false,
  blocked = false,
  pull?: PullState,
  run?: SidebarRun
): ChatStatus | undefined {
  if (permission === 'question') return { group: 'Needs you', label: 'Question', icon: 'chat' };
  if (permission) return { group: 'Needs you', label: 'Approval needed', icon: 'key' };
  if (review) return { group: 'Needs you', label: 'Review needed', icon: 'key' };
  if (running && blocked) return { group: 'Needs you', label: 'Blocked', icon: 'alert' };
  if (running) return { group: 'Running', label: 'Running', icon: 'clock' };
  const last = lines.at(-1);
  const trail = last?.trail;
  if (unread && last?.failed && !trail?.stopped)
    return { group: 'Needs you', label: trail?.signIn ? 'Sign in' : 'Interrupted', icon: 'alert' };
  if (
    lines.some(
      (l) =>
        l.sets?.some((s) => s.items.some((item) => item.state === 'waiting')) ||
        l.trail?.readAsks?.some((a) => !a.answer) ||
        l.noted?.some((n) => n.waiting)
    )
  )
    return { group: 'Needs you', label: 'Review needed', icon: 'key' };
  if (unread && trail?.blocked && !trail.stopped)
    return { group: 'Needs you', label: 'Blocked', icon: 'alert' };
  if (pull && pull !== 'stopped' && pull !== 'closed') {
    if (watching(pull))
      return {
        group: 'Running',
        label: pull === 'monitoring' || pull === 'awaitingDraft' ? pullLabels[pull] : 'Watching PR',
        icon: 'clock'
      };
    if (
      ['created', 'merged', 'green', 'ciPassed', 'noCI', 'draftReady', 'ciStopped'].includes(pull)
    )
      return { group: 'Finished', label: pullLabels[pull], icon: 'check' };
    return { group: 'Needs you', label: pullLabels[pull], icon: 'alert' };
  }
  // A search or status filter shows the underlying chat instead of the stack.
  if (run && run.finished !== undefined) {
    const { label } = runBadge(run);
    const duration = run.finished - run.started;
    if (label === 'Completed' || label === 'Stopped')
      return { group: 'Finished', label, icon: label === 'Stopped' ? 'pause' : 'check', duration };
    return { group: 'Needs you', label, icon: label === 'Ready' ? 'check' : 'pause', duration };
  }
  if (!unread || last?.role !== 'uuli') return;
  return trail?.stopped
    ? { group: 'Finished', label: 'Stopped', icon: 'pause', duration: trail.ms }
    : { group: 'Finished', label: 'Completed', icon: 'check', duration: trail?.ms };
}

export type UpdateRead = { started?: number; count: number; last: string };

export function unseenPosts(ids: string[], seen?: UpdateRead) {
  return seen ? ids.slice(ids.lastIndexOf(seen.last) + 1) : ids;
}

export function atChatTail(s: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>) {
  return s.clientHeight > 0 && s.scrollHeight - s.scrollTop - s.clientHeight <= 8;
}

export function activityLabel(
  status: ChatStatus,
  active: ChatActivity | null | undefined,
  now: number,
  seen?: UpdateRead
) {
  if (!active || status.group !== 'Running') return status.label;
  if (now - active.last >= 60_000) return 'Quiet';
  const count = active.updates - (seen?.started === active.started ? seen.count : 0);
  return count > 0 ? 'Running · ' + count + (count === 1 ? ' update' : ' updates') : status.label;
}

/** A fixed-width clock for the sidebar. */
export function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    (minutes >= 60 ? Math.floor(minutes / 60) + ':' + two(minutes % 60) : minutes) +
    ':' +
    two(seconds % 60)
  );
}
