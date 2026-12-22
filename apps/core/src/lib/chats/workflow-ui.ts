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

export function reviewLabel(state: string) {
  switch (state) {
    case 'waiting_alignment':
      return 'Review & align';
    case 'waiting_gate':
      return 'Review step';
    case 'interrupted':
      return 'Review & resume';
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
