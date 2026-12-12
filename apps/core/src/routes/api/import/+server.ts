import { error, json } from '@sveltejs/kit';
import { importedCount, importOpenBrain, removeOpenBrain } from '#lib/server/import/open-brain.ts';

/** How many thoughts were imported from Open Brain. */
export async function GET() {
  return json({ imported: await importedCount() });
}

/** { content } (the file's text, read in the page) or { path }: import an Open Brain export. */
export async function POST({ request }) {
  const body = (await request.json()) as { content?: unknown; path?: unknown };
  const content = typeof body.content === 'string' ? body.content : undefined;
  const path = typeof body.path === 'string' ? body.path : undefined;
  if (!content && !path) error(400, 'content or path: none given');
  try {
    return json({ ok: true, ...(await importOpenBrain({ content, path })) });
  } catch (e) {
    return json({ ok: false, why: e instanceof Error ? e.message : String(e) });
  }
}

/** Takes every imported thought out again. */
export async function DELETE() {
  return json({ ok: true, removed: await removeOpenBrain() });
}
