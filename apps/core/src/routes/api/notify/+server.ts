import { json } from '@sveltejs/kit';
import { nextNotice } from '#lib/server/notify.ts';

/**
 * The notification the shell posts on this poll, `{ title, body, silent: true }`, or null. Each
 * counts against the daily cap, so only the shell asks. No AI; nothing leaves the Mac.
 */
export async function GET() {
  return json(await nextNotice());
}
