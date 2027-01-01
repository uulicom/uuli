import { tokenReport } from '#lib/server/ai/usage.ts';
import { answerUsage } from '#lib/server/ai/usage-request.ts';

export async function GET({ url }) {
  return answerUsage('report', url.searchParams.get('period') ?? '7d', (p) => tokenReport(p));
}
