import { tokenReport } from '#lib/server/ai/usage.ts';
import { answerUsage, askedSpan } from '#lib/server/ai/usage-request.ts';

export async function GET({ url }) {
  return answerUsage('report', askedSpan(url, '7d'), tokenReport);
}
