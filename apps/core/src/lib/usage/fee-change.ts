// What came of saving or removing a fee. A change that was kept, one that was refused and one nobody
// can be sure of each need different words: "try again" is wrong for all but a plain failure.
import type { FeeDraft, SubscriptionReport } from './subscriptions.ts';

export type FeeChange = { action: 'save'; fee: FeeDraft } | { action: 'remove'; id: string };
/** `report` is null when the change was kept but the list could not be read again after it. */
export type FeeOutcome =
  { kept: true; report: SubscriptionReport | null } | { kept: false; problem: string };

const done = { save: 'saved', remove: 'removed' } as const;

/** Above the list when it is older than the last change. */
export const staleWords = (action: FeeChange['action']) =>
  `Your fee was ${done[action]}, but Uuli couldn’t refresh this list.`;

export async function changeFee(
  path: string,
  change: FeeChange,
  request: typeof fetch = fetch
): Promise<FeeOutcome> {
  const { action } = change;
  let answer: Response;
  try {
    answer = await request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(change)
    });
  } catch {
    // The request may have arrived before the connection broke.
    return {
      kept: false,
      problem: `Uuli didn’t get an answer, so this fee may already be ${done[action]}. Check the list before you try again.`
    };
  }
  const body = await answer.json().catch(() => null);
  if (answer.ok) return { kept: true, report: body };
  // Only a refusal's own words are for the person. Any other failure could hold anything.
  const reason = answer.status === 400 && body?.message;
  return {
    kept: false,
    problem:
      typeof reason === 'string' && reason ? reason : `Uuli couldn’t ${action} this fee. Try again.`
  };
}
