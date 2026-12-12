import { json } from '@sveltejs/kit';
import { contactNames } from '#lib/server/gate/names.ts';

/**
 * Who each "contact N" an AI hears stands for, so What matters can show the user names. Read on
 * this Mac for this Mac's own screen; nothing leaves, so no ledger row.
 */
export async function GET() {
  return json({ names: await contactNames() });
}
