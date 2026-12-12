// Which guardrails a guard call checks, by what it is for. Only the secrets check is matched in
// code; every other rule is a topic the user's AI applies.
import type { Guardrail } from '@uuli/contract';
import { BUILTIN_GUARDRAILS, onByDefault } from './guard.ts';

/** What a guard call is for. Each purpose has its own builder below. */
export type GuardPurpose = 'scan' | 'day' | 'say' | 'writing' | 'organize';

/**
 * Whether a built-in is on: a stored row with a built-in's id is the user's switch for it; with
 * none, only the secrets category is on (`onByDefault`).
 */
export function switchedOn(stored: Guardrail[]): (builtin: Guardrail) => boolean {
  const byId = new Map(stored.map((r) => [r.id, r]));
  return (b) => byId.get(b.id)?.enabled ?? onByDefault(b);
}

/**
 * The secrets check (the built-in `credentials` rule), always on: a secret or a one-time code is
 * never kept or sent. It is the only rule a guard call reads: the user's own rules and the other
 * built-in topics are topics their AI applies to what it writes for someone, never words matched
 * here (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
 */
function secretsOn(): Guardrail[] {
  return BUILTIN_GUARDRAILS.filter((b) => b.category === 'credentials').map((b) => ({
    ...b,
    enabled: true
  }));
}

const BUILDERS: Record<GuardPurpose, (stored: Guardrail[]) => Guardrail[]> = {
  // A scan, the day and the writing corpus drop a secret before anything is stored; what leaves
  // holds one back; Organize never puts a name that looks like a secret on its page.
  scan: () => secretsOn().map((b) => ({ ...b, kind: 'never_store' as const })),
  day: () => secretsOn().map((b) => ({ ...b, kind: 'never_store' as const })),
  say: () => secretsOn().map((b) => ({ ...b, kind: 'never_say' as const })),
  writing: () => secretsOn().map((b) => ({ ...b, kind: 'never_store' as const })),
  organize: () => secretsOn()
};

/**
 * The rules a guard call for `purpose` checks, from the rows the user saved (their own rules,
 * and switches for the built-ins). Pure: the caller reads the rows.
 */
export function rulesFor(purpose: GuardPurpose, stored: Guardrail[]): Guardrail[] {
  return BUILDERS[purpose](stored);
}
