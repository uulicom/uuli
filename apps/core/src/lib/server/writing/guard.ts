// The corpus guard: a piece of the user's writing is kept (and may later leave) only if every rule
// on lets it through (`rulesFor('writing')`, stricter than the day's) and it is not a secret.
import type { Guardrail } from '@uuli/contract';
import { decideText, looksSecret } from '@uuli/funnel';

/** Why a piece is not kept, or null when it may be kept. */
export function guardPiece(text: string, rules: Guardrail[]): 'secret' | 'rule' | null {
  if (looksSecret(text)) return 'secret';
  return decideText({ text }, rules).action === 'keep' ? null : 'rule';
}
