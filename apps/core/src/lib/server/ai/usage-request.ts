import { error, json } from '@sveltejs/kit';
import { record } from '../diagnostics.ts';
import { timeRead } from '../timing.ts';
import type { Period } from './usage.ts';

/** Answers a usage route. Diagnostics get the view and the time taken, never a count or a name. */
export async function answerUsage<T>(
  view: 'report' | 'summary',
  period: string,
  read: (period: Period) => Promise<T>
) {
  if (period !== '24h' && period !== '7d' && period !== '30d') error(400, 'Choose 24h, 7d or 30d.');
  const start = performance.now();
  try {
    const data = await timeRead(`usage.${view}`, () => read(period));
    return json(data, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    record('usage.failed', { view, ms: Math.round(performance.now() - start) }, 'error');
    throw e;
  }
}
