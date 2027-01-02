import { currentPrices } from '#lib/server/ai/price-updates.ts';
import { costReport } from '#lib/server/ai/usage-cost.ts';
import { answerUsage, askedSpan } from '#lib/server/ai/usage-request.ts';

export async function GET({ url }) {
  return answerUsage('cost', askedSpan(url, '7d'), async (span, now) =>
    costReport(span, now, [await currentPrices()])
  );
}
