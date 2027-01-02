import { error, json } from '@sveltejs/kit';
import { dayOf } from '@uuli/contract';
import { PAGE_PERIODS, rangeProblem, type DayRange, type Span } from '../../usage/span.ts';
import { record } from '../diagnostics.ts';
import { timeRead } from '../timing.ts';

/** What an address asks for, not checked yet: a period by name, or `custom` with its days. */
type Asked = string | { from: string | null; to: string | null };
export function askedSpan({ searchParams: q }: URL, otherwise: Span & string): Asked {
  const period = q.get('period') ?? otherwise;
  return period === 'custom' ? { from: q.get('from'), to: q.get('to') } : period;
}

function checked(asked: Asked, now: Date): Span {
  if (typeof asked === 'string')
    return (
      PAGE_PERIODS.find((p) => p === asked) ?? error(400, 'Choose 24h, 7d, 30d, 90d or custom.')
    );
  const problem = rangeProblem(asked.from, asked.to, dayOf(now));
  if (problem) error(400, problem);
  return asked as DayRange;
}

/**
 * Answers a usage route for a span. The days are checked and read against one clock, so midnight
 * cannot fall between the two.
 */
export async function answerUsage<T>(
  view: 'report' | 'summary' | 'cost',
  asked: Asked,
  read: (span: Span, now: Date) => Promise<T>
) {
  const now = new Date();
  const span = checked(asked, now);
  return answerRead(view, () => read(span, now));
}

/** Diagnostics get the view and the time taken, never a count, an amount, a name or a date. */
export async function answerRead<T>(
  view: 'report' | 'summary' | 'cost' | 'subscriptions',
  read: () => Promise<T>
) {
  const start = performance.now();
  try {
    const data = await timeRead(`usage.${view}`, read);
    return json(data, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    record('usage.failed', { view, ms: Math.round(performance.now() - start) }, 'error');
    throw e;
  }
}
