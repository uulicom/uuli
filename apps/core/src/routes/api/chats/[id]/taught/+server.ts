import { json } from '@sveltejs/kit';
import { taughtIn } from '#lib/server/learned.ts';

/** Whether this chat taught something Uuli still holds, asked on the Delete click. */
export async function GET({ params }) {
  return json({ taught: await taughtIn(params.id) });
}
