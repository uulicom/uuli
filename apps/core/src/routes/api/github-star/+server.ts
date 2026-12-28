import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { starStatus, starActions } from '#lib/server/github-star.ts';

const options = { headers: { 'cache-control': 'no-store' } };
const act = starActions();
const input = z.union([
  z.strictObject({ action: z.enum(['idle', 'dismiss', 'accounts']) }),
  z.strictObject({ action: z.literal('star'), login: z.string().max(39), id: z.uuid() })
]);

export async function GET() {
  return json(await starStatus(), options);
}
export async function POST({ request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(400);
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) error(400);
  return json(await act(body.data), options);
}
