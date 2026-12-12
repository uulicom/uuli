import { error, json } from '@sveltejs/kit';
import { thoughtChanges, undoThoughtChange } from '#lib/server/mcp-thoughts.ts';

/** What the user's AI saved, changed or forgot in the last 7 days, newest first, with Undo. */
export async function GET() {
  return json({ changes: await thoughtChanges() });
}

/** { undo: id }: put one change back. */
export async function POST({ request }) {
  const body = (await request.json()) as { undo?: unknown };
  if (typeof body.undo !== 'string') error(400, 'undo: not a change id');
  return json({ ok: await undoThoughtChange(body.undo) });
}
