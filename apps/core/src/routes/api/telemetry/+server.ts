import { countDay, setDaily, dailyNotice, answerDailyNotice } from '#lib/server/activity-count.ts';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { reportReference } from '#lib/server/telemetry-wire.ts';
import { sharingStatus, changeSharing, shareOne } from '#lib/server/telemetry.ts';

export async function GET({ url }: { url?: URL } = {}) {
  if (url?.searchParams.has('daily-notice'))
    return json({ notice: await dailyNotice() }, { headers: { 'cache-control': 'no-store' } });
  return json(await sharingStatus(), { headers: { 'cache-control': 'no-store' } });
}
export async function POST({ request }: { request: Request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return json({ ok: false }, { status: 415 });
  const data = await request.json().catch(() => null);
  if (z.strictObject({ foreground: z.literal(true) }).safeParse(data).success)
    return json({ counted: await countDay() });
  const notice = z.strictObject({ dailyNotice: z.boolean() }).safeParse(data);
  if (notice.success) return json({ saved: await answerDailyNotice(notice.data.dailyNotice) });
  const daily = z
    .strictObject({ daily: z.boolean(), initial: z.boolean().optional() })
    .safeParse(data);
  if (daily.success) {
    if (!(await setDaily(daily.data.daily, !!daily.data.initial)))
      return json({ ok: false }, { status: 403 });
    return GET();
  }
  const once = z.strictObject({ reference: reportReference, request: z.uuidv4() }).safeParse(data);
  if (once.success) return json({ queued: await shareOne(once.data.reference, once.data.request) });
  const input = z.strictObject({ enabled: z.boolean(), performance: z.boolean() }).safeParse(data);
  if (!input.success) return json({ ok: false }, { status: 400 });
  if (!(await changeSharing(input.data.enabled, input.data.performance)))
    return json({ ok: false }, { status: 403 });
  return GET();
}
