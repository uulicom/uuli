import { usageSummary } from '#lib/server/ai/usage-summary.ts';
import { answerUsage } from '#lib/server/ai/usage-request.ts';

export async function GET({ url }) {
  return answerUsage('summary', url.searchParams.get('period') ?? '24h', (p) => usageSummary(p));
}
