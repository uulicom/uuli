import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';

/**
 * "Let my AI see my list": whether the MCP server's my_list carries what others asked, fenced, and
 * the connected AI may close items and set due dates. Off by default.
 */
export async function GET() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return json({ on: !!access?.aiSeesList });
}

/** { on }: turn it on or off. */
export async function POST({ request }) {
  const body = (await request.json()) as { on?: unknown };
  if (typeof body.on !== 'boolean') error(400, 'on: not true or false');
  const mem = await memory();
  const access = (await mem.getSetting<AccessChoice>('access')) ?? { sources: {}, folders: [] };
  await mem.setSetting('access', { ...access, aiSeesList: body.on });
  return json({ ok: true });
}
