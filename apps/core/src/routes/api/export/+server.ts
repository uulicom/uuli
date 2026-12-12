import { error, json } from '@sveltejs/kit';
import { exportFolder, MIN_PASSWORD, writeExport } from '#lib/server/export.ts';

/** Where an export goes by default, and the shortest password. */
export async function GET() {
  return json({ folder: exportFolder(), minPassword: MIN_PASSWORD });
}

/** { password, folder? }: write an encrypted export and say where it is. */
export async function POST({ request }) {
  const body = (await request.json()) as { password?: unknown; folder?: unknown };
  if (typeof body.password !== 'string') error(400, 'password: not given');
  try {
    const r = await writeExport(
      body.password,
      typeof body.folder === 'string' && body.folder.trim() ? body.folder : undefined
    );
    return json({ ok: true, ...r });
  } catch (e) {
    return json({ ok: false, why: e instanceof Error ? e.message : String(e) });
  }
}
