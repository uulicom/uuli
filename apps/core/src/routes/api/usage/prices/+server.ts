import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { priceStatus, setPriceUpdates } from '#lib/server/ai/price-updates.ts';

const answer = async () => json(await priceStatus(), { headers: { 'cache-control': 'no-store' } });

export const GET = answer;
export async function POST({ request }: { request: Request }) {
  const input = z
    .strictObject({ on: z.boolean() })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return json({ ok: false }, { status: 400 });
  if (!(await setPriceUpdates(input.data.on))) return json({ ok: false }, { status: 403 });
  return answer();
}
