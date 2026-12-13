import { error, json } from '@sveltejs/kit';
import { tokenReport } from '#lib/server/ai/usage.ts';

export async function GET({ url }) {
  const period = url.searchParams.get('period') ?? '7d';
  if (period !== '24h' && period !== '7d' && period !== '30d') error(400, 'Choose 24h, 7d or 30d.');
  return json(await tokenReport(period), { headers: { 'cache-control': 'no-store' } });
}
