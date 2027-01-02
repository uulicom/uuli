import { error, json } from '@sveltejs/kit';
import { currentPrices } from '#lib/server/ai/price-updates.ts';
import {
  costEstimator,
  FeeRefused,
  removeFee,
  saveFee,
  subscriptionReport
} from '#lib/server/ai/subscription-value.ts';
import { answerRead } from '#lib/server/ai/usage-request.ts';
import { record } from '#lib/server/diagnostics.ts';

// The same prices as the Cost tab, read once so every fee is set beside the same ones.
const answer = () =>
  answerRead('subscriptions', async () => {
    const now = new Date();
    return subscriptionReport(costEstimator(now, [await currentPrices()]), now);
  });

export const GET = answer;

/**
 * Saves or removes one fee, then answers with the fresh comparison, or with null when the change was
 * kept and only the comparison failed. A refusal is a 400 with its reason in words for the person.
 */
export async function POST({ request }: { request: Request }) {
  const body = await request.json().catch(() => null);
  const action = body?.action;
  if (action !== 'save' && action !== 'remove') error(400, 'Choose save or remove.');
  try {
    await (action === 'save' ? saveFee(body.fee) : removeFee(body.id));
  } catch (e) {
    if (e instanceof FeeRefused) error(400, e.message);
    record('usage.fee', { action, outcome: 'failed' }, 'error');
    error(500, 'Couldn’t save this change.');
  }
  record('usage.fee', { action, outcome: 'done' });
  // `answerRead` has already noted why it failed.
  return answer().catch(() => json(null, { headers: { 'cache-control': 'no-store' } }));
}
