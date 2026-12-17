import type { Line } from './thread.ts';
import type { ChatActivity } from './progress.ts';

export const groups = ['Needs you', 'Running', 'Finished'] as const;
export type Group = (typeof groups)[number];

export type ChatStatus = {
  group: Group;
  label: string;
  icon: 'alert' | 'check' | 'clock' | 'pause' | 'key';
  duration?: number;
};

export function chatStatus(
  running: boolean,
  permission: boolean,
  unread: boolean,
  lines: readonly Line[] = [],
  review = false
): ChatStatus | undefined {
  if (permission) return { group: 'Needs you', label: 'Approval needed', icon: 'key' };
  if (review) return { group: 'Needs you', label: 'Review needed', icon: 'key' };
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
  if (!unread || last?.role !== 'uuli') return;
  return trail?.stopped
    ? { group: 'Finished', label: 'Stopped', icon: 'pause', duration: trail.ms }
    : { group: 'Finished', label: 'Completed', icon: 'check', duration: trail?.ms };
}

export function activityLabel(
  status: ChatStatus,
  active: ChatActivity | null | undefined,
  now: number
) {
  if (!active || status.group !== 'Running') return status.label;
  if (now - active.last >= 60_000) return 'Quiet';
  return active.updates
    ? 'Running · ' + active.updates + (active.updates === 1 ? ' update' : ' updates')
    : status.label;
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
