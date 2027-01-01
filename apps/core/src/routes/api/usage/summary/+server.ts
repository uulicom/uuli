import { usageSummary } from '#lib/server/ai/usage-summary.ts';
import { answerUsage, askedSpan } from '#lib/server/ai/usage-request.ts';

export async function GET({ url }) {
  return answerUsage('summary', askedSpan(url, '24h'), usageSummary);
}
