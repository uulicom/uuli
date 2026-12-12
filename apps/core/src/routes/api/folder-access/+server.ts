import { error, json } from '@sveltejs/kit';
import { fullDiskGranted } from '#lib/server/full-disk.ts';
import {
  askFolder,
  folderAccess,
  GUARDED,
  GUARDED_NAME,
  skipFolders,
  type Guarded
} from '#lib/server/folder-access.ts';

const isGuarded = (v: unknown): v is Guarded => GUARDED.includes(v as Guarded);

/**
 * Desktop, Documents and Downloads, each as Uuli may read it now (`lib/server/folder-access.ts`),
 * and whether Full Disk Access covers them. Asks macOS nothing.
 */
export async function GET() {
  const now = await folderAccess();
  return json({
    fullDisk: fullDiskGranted(),
    folders: GUARDED.map((id) => ({ id, name: GUARDED_NAME[id], access: now[id] }))
  });
}

/**
 * `{ ask: id }`: the person pressed Allow, so macOS asks them for that folder; the answer says
 * where it stands, `asking` while macOS's question is up. `{ skip: true }`: they chose not to
 * share the folders not yet answered.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { ask?: unknown; skip?: unknown };
  if (body.skip === true) {
    await skipFolders();
    return json({ ok: true });
  }
  if (!isGuarded(body.ask)) error(400, 'ask: not desktop, documents or downloads');
  return json({ id: body.ask, access: await askFolder(body.ask) });
}
