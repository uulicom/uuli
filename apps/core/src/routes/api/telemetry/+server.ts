import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { reportReference } from '#lib/server/telemetry-wire.ts';
import { sharingStatus, changeSharing, shareOne } from '#lib/server/telemetry.ts';

export async function GET() {
  return json(await sharingStatus(), { headers: { 'cache-control': 'no-store' } });
}
export async function POST({ request }: { request: Request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return json({ ok: false }, { status: 415 });
  const data = await request.json().catch(() => null);
  const once = z.strictObject({ reference: reportReference, request: z.uuidv4() }).safeParse(data);
  if (once.success) return json({ queued: await shareOne(once.data.reference, once.data.request) });
  const input = z.strictObject({ enabled: z.boolean(), performance: z.boolean() }).safeParse(data);
  if (!input.success) return json({ ok: false }, { status: 400 });
  if (!(await changeSharing(input.data.enabled, input.data.performance)))
    return json({ ok: false }, { status: 403 });
  return GET();
}
