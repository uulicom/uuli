import { error, json } from '@sveltejs/kit';
import { setSlipping, slippingOn } from '#lib/server/order/index.ts';

/**
 * "Mark promises that are slipping": whether Home marks a late promise or ask the user took on, and
 * the menu bar counts late promises. On unless turned off.
 */
export async function GET() {
  return json({ on: await slippingOn() });
}

/** { on }: turn it on or off. The order reads it each time it is read, so Home and the menu bar follow at once. */
export async function POST({ request }) {
  const body = (await request.json()) as { on?: unknown };
  if (typeof body.on !== 'boolean') error(400, 'on: not true or false');
  await setSlipping(body.on);
  return json({ ok: true });
}
