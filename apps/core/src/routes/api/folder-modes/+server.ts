import { error, json } from '@sveltejs/kit';
import { folderModes, setTitlesOnly } from '#lib/server/folder-modes.ts';

/** Each picked folder and whether Uuli reads only its files' titles and dates. */
export async function GET() {
  return json({ folders: await folderModes() });
}

/**
 * `{ path, titlesOnly }`: set one picked folder to titles and dates only, or back. Turning it on
 * drops at once what was kept of its files' text, and answers how much (`dropped`, counts only).
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => null)) as {
    path?: unknown;
    titlesOnly?: unknown;
  } | null;
  if (!body || typeof body.path !== 'string' || typeof body.titlesOnly !== 'boolean')
    error(400, 'path and titlesOnly');
  const done = await setTitlesOnly(body.path, body.titlesOnly);
  if (!done.ok) error(404, 'path: not a folder you picked');
  return json({ ok: true, dropped: done.dropped });
}
