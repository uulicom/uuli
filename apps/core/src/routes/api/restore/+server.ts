import { error, json } from '@sveltejs/kit';
import { restoreExport } from '#lib/server/export.ts';

/** { content | path, password }: put an export back. */
export async function POST({ request }) {
  const body = (await request.json()) as { content?: unknown; path?: unknown; password?: unknown };
  if (typeof body.password !== 'string') error(400, 'password: not given');
  const content = typeof body.content === 'string' ? body.content : undefined;
  const path = typeof body.path === 'string' ? body.path : undefined;
  if (!content && !path) error(400, 'content or path: none given');
  try {
    return json({ ok: true, restored: await restoreExport({ content, path }, body.password) });
  } catch (e) {
    return json({ ok: false, why: e instanceof Error ? e.message : String(e) });
  }
}
