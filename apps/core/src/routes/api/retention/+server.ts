import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { validLimit } from '#lib/retention.ts';
import { expireText, RESET, retention } from '#lib/server/expire.ts';

export async function GET() {
  return json(await retention());
}

export async function POST({ request }: { request: Request }) {
  const body = await request.json().catch(() => null);
  if (body?.action === 'limit' && body.confirm === true && validLimit(body.source, body.days)) {
    const count = await expireText({ source: body.source, days: body.days });
    return json({ ...(await retention()), count });
  }
  if ((body?.action === 'reset' && body.confirm === 'DELETE') || body?.action === 'cancel') {
    await (await memory()).setSetting(RESET, body.action === 'reset');
    return json(await retention());
  }
  return json({ error: 'Check the source, time and confirmation.' }, { status: 400 });
}
