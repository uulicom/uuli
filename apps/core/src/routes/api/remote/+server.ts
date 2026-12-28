import { allowPower, claimPower, finishPower, observePower } from '#lib/server/remote/awake.ts';
import { z } from 'zod';
import { replySeen } from '#lib/server/remote/alerts.ts';
import { error, json } from '@sveltejs/kit';
import { desktopAlerts, desktopAlertChoice } from '#lib/server/remote/inbox.ts';
import { choice, change, devices, pairedAlertPhones } from '#lib/server/remote/service.ts';

const headers = { 'cache-control': 'no-store' };
export async function GET() {
  return json(await devices(), { headers });
}

export async function POST({ request }: { request: Request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  if (Number(request.headers.get('content-length')) > 4096) error(413);
  const body = await request.json().catch(() => null);
  if (request.headers.get('x-uuli-devices') !== '1') error(403);
  if (body?.action === 'alerts') {
    const parsed = desktopAlertChoice.safeParse(body.change);
    if (!parsed.success) error(400);
    try {
      return json(await desktopAlerts(pairedAlertPhones(), parsed.data), { headers });
    } catch {
      error(409, 'Refresh linked devices and try again.');
    }
  }
  if (body?.action === 'seen') {
    const read = z.strictObject({ action: z.literal('seen'), replyId: z.uuid() }).safeParse(body);
    if (!read.success) error(400);
    await replySeen(read.data.replyId);
    return json({}, { headers });
  }
  if (body?.action === 'awake-claim') return json(await claimPower(), { headers });
  if (body?.action === 'awake-authorize') return json(await allowPower(body.id), { headers });
  if (body?.action === 'awake-result') return json(finishPower(body), { headers });
  if (body?.action === 'awake-observe') return json(observePower(body), { headers });
  const input = choice.safeParse(body);
  if (!input.success) error(400);
  try {
    return json(await change(input.data), { headers });
  } catch {
    error(409, 'Check your phone connection and try again.');
  }
}
