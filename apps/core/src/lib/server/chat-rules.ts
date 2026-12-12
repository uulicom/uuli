// What a chat's rule tools did this turn, kept under the answer as cards with Undo. A rule is made,
// changed or removed only by the AI's rule tools, with exactly the answers it passed
// (`gate/rule-answers.ts`): no line of the answer and no reading of the user's words makes one.
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import { cardOf, type RuleMade } from './gate/rule-answers.ts';

export type { RuleMade };

/** A saved rule as a chat's card keeps it, with its effect. */
export const madeOf = cardOf;

/** The cards a turn's rule tools left, as the answer keeps them. */
export function rulesOfTurn(byTools: readonly RuleMade[] = []): RuleMade[] {
  return [...byTools];
}
