import { json } from '@sveltejs/kit';
import { systemTimezone } from '#lib/server/system-timezone.ts';

export function GET() {
  return json(
    { now: Date.now(), timeZone: systemTimezone() },
    { headers: { 'cache-control': 'no-store' } }
  );
}
