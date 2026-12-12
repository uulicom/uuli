import { json } from '@sveltejs/kit';
import { askMirror, mirrorView } from '#lib/server/mirror.ts';

/** The latest look, empty before the first, and the insights the user said are not them. */
export async function GET() {
  return json({ mirror: await mirrorView() });
}

/** Look again: five new things your world says about you. */
export async function POST() {
  const result = await askMirror();
  return 'error' in result ? json(result, { status: 409 }) : json({ mirror: result });
}
