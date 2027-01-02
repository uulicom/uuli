import type { SpecialistTarget, StageDefinition } from '@uuli/contract';

type Mode = SpecialistTarget['mode'];

// A saved preference is shown on the launch card only within its approved scope.
export function reviewedMode(preferences: (Mode | undefined)[], developer: boolean): Mode {
  const first = preferences[0] ?? 'ask';
  if (preferences.some((mode) => (mode ?? 'ask') !== first)) return 'plan';
  if (!developer && first !== 'plan') return 'ask';
  return first;
}

export function reworkNotes(stages: StageDefinition[]) {
  return stages.flatMap(({ name, loop }) => {
    const build = loop && stages.find((s) => s.id === loop.backToStageId);
    return build && loop
      ? [
          name +
            ' sends blockers back to ' +
            build.name +
            ' for up to ' +
            (loop.maxLoops ?? 3) +
            ' rounds of fixes.'
        ]
      : [];
  });
}

export const interruptionNotice =
  'Work was interrupted. The team needs you to decide whether to resume.';

export function teamNotice(state: string) {
  switch (state) {
    case 'interrupted':
      return interruptionNotice;
    case 'waiting_alignment':
      return 'Review the team’s plan before work begins.';
    case 'waiting_gate':
      return 'The team has finished a step. Review the work and decide what happens next.';
    case 'needs_user':
      return 'The team needs your guidance to continue.';
    case 'paused_quota':
      return 'Work paused at a usage limit. Check when it resets or switch providers.';
    default:
      return '';
  }
}

export function reviewLabel(state: string) {
  switch (state) {
    case 'waiting_alignment':
      return 'Review & align';
    case 'waiting_gate':
      return 'Review step';
    case 'interrupted':
      return 'Review paused work';
    case 'paused_quota':
      return 'Review quota';
    case 'needs_user':
      return 'Give guidance';
    case 'completed':
      return 'View results';
    case 'cancelled':
    case 'failed':
      return 'View details';
    default:
      return '';
  }
}

// Each Activity view owns its own guard. Polls can arrive before navigation finishes.
export function hudRequest() {
  let opening = '';
  return (
    url: { href: string; searchParams: Pick<URLSearchParams, 'get'> },
    ticket?: { id: string; private?: boolean; runstate: string }
  ) => {
    const review = url.searchParams.get('review') === '1';
    const change = url.searchParams.get('switch') === '1';
    if (!review && !change) {
      opening = '';
      return;
    }
    if (
      !ticket ||
      ticket.id !== url.searchParams.get('run') ||
      ticket.private ||
      (!review && ticket.runstate !== 'paused_quota') ||
      opening === url.href
    )
      return;
    opening = url.href;
    const next = new URL(url.href);
    next.searchParams.delete('review');
    next.searchParams.delete('switch');
    return next;
  };
}
