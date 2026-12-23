import { json } from '@sveltejs/kit';
import { askMirror, mirrorView } from '#lib/server/mirror.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';

/** The latest look, empty before the first, and the insights the user said are not them. */
export async function GET() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return json({ mirror: await mirrorView(), hasAI: !!access?.agent && !access.privateMode });
}

/** Look again: five new things your world says about you. */
export async function POST() {
  const result = await askMirror();
  return 'error' in result ? json(result, { status: 409 }) : json({ mirror: result });
}
