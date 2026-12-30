// The card of urgent steps after acting on a scam: the AI's own steps, in its words, from its
// `scam_steps` call (`lib/server/live/scam-steps-tool.ts`). It is the only copy of the steps: no
// template words them. Each step is the open list item it already is, by the id the AI gave and
// Uuli checked, or an Add that puts it on Your list. One card a chat: a later call marks the older
// cards `replaced`. Plain TypeScript, read by the chat page, `/api/scam-steps` and the chat's
// history. Nothing here reads the user's words.
// Decision: docs/decisions/2026-12-09_the-scam-card-is-the-ais-own-steps.md.

/** The most steps one card shows. */
export const STEPS_MAX = 6;
/** The longest step kept: the length of a list item's title. */
export const STEP_CHARS = 200;

/** One step: the AI's words, and the open list item it already is, by id. */
export interface ScamStep {
  text: string;
  item?: string;
}

/** The card an answer keeps in its trail. */
export interface ScamFollowUp {
  steps: ScamStep[];
  /** A later call in the chat made a newer card: this one shows "Updated below". */
  replaced?: true;
}

/** One step as kept, or null: words of its own, cut to `STEP_CHARS`, and an id that is text. */
function readStep(x: unknown): ScamStep | null {
  const s = x as { text?: unknown; item?: unknown } | null;
  if (!s || typeof s !== 'object' || typeof s.text !== 'string') return null;
  const text = s.text.trim().slice(0, STEP_CHARS);
  if (!text) return null;
  return typeof s.item === 'string' && s.item ? { text, item: s.item } : { text };
}

/**
 * The card an answer's trail keeps (`scamSteps`), or null. A card kept before the steps were the
 * AI's own (step ids, no words) has nothing to show and reads as none.
 */
export function scamStepsIn(trail: unknown): ScamFollowUp | null {
  const actions = (trail as { cardActions?: unknown } | null)?.cardActions;
  if (
    Array.isArray(actions) &&
    actions.some((a) => typeof a?.key === 'string' && a.key.startsWith('stepsDismissed:'))
  )
    return null;
  const kept = (trail as { scamSteps?: { steps?: unknown; replaced?: unknown } } | null)?.scamSteps;
  if (!kept || !Array.isArray(kept.steps)) return null;
  const steps = kept.steps
    .map(readStep)
    .filter((s): s is ScamStep => !!s)
    .slice(0, STEPS_MAX);
  if (!steps.length) return null;
  return kept.replaced === true ? { steps, replaced: true } : { steps };
}

/**
 * The steps of a card still in force, for the chat's history (`HeardTurn.steps`), so the AI reads
 * its own card as the person sees it. A replaced card gives none.
 */
export function stepsOf(trail: unknown): { steps: string[] } | Record<string, never> {
  const card = scamStepsIn(trail);
  return card && !card.replaced ? { steps: card.steps.map((s) => s.text) } : {};
}
