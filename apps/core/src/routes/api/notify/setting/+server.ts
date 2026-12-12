import { error, json } from '@sveltejs/kit';
import {
  NOTICE_CAPS,
  noticesChoice,
  setNoticesChoice,
  type NoticesChoice
} from '#lib/server/notify.ts';

/** Settings' Mac notifications: `{ on, cap, caps }`, the caps being the choices the switch offers. */
const answer = async () => json({ ...(await noticesChoice()), caps: NOTICE_CAPS });

export async function GET() {
  return answer();
}

/** { on?, cap? }: saves only the fields given, and answers the setting as saved. */
export async function POST({ request }) {
  const body = (await request.json()) as { on?: unknown; cap?: unknown };
  const change: Partial<NoticesChoice> = {};
  if (body.on !== undefined) {
    if (typeof body.on !== 'boolean') error(400, 'on: not true or false');
    change.on = body.on;
  }
  if (body.cap !== undefined) {
    if (typeof body.cap !== 'number' || !NOTICE_CAPS.includes(body.cap))
      error(400, `cap: not one of ${NOTICE_CAPS.join(', ')}`);
    change.cap = body.cap;
  }
  await setNoticesChoice(change);
  return answer();
}
