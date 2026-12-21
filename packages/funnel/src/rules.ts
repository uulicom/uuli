import type { Guardrail } from '@uuli/contract';
import { onByDefault } from './guard.ts';

/** What a guard call is for. Each purpose has its own builder below. */
export type GuardPurpose = 'scan' | 'day' | 'say' | 'writing' | 'organize';

/**
 * Whether a built-in is on: a stored row with a built-in's id is the user's switch for it; with
 * none, the topic is off (`onByDefault`).
 */
export function switchedOn(stored: Guardrail[]): (builtin: Guardrail) => boolean {
  const byId = new Map(stored.map((r) => [r.id, r]));
  return (b) => byId.get(b.id)?.enabled ?? onByDefault(b);
}

// Topic preferences are applied by the AI when writing for others.
export function rulesFor(_purpose: GuardPurpose, _stored: Guardrail[]): Guardrail[] {
  return [];
}
