import type { SpecialistTarget } from '@uuli/contract';

type Mode = SpecialistTarget['mode'];

// Auto always needs an explicit choice on this launch, even with a saved grant.
export function reviewedMode(preferences: (Mode | undefined)[], developer: boolean): Mode {
  const first = preferences[0] ?? 'ask';
  if (preferences.some((mode) => (mode ?? 'ask') !== first)) return 'plan';
  if (first === 'auto' || (!developer && first !== 'plan')) return 'ask';
  return first;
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
