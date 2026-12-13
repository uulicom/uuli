import { error, json } from '@sveltejs/kit';
import type { AccessChoice, WriteFolder } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { readHome } from '#lib/server/homes.ts';
import { shown } from '#lib/server/live/scope.ts';
import { ADD_REFUSED, addable, writeFoldersOf } from '#lib/server/live/write-scope.ts';

/**
 * "Let Uuli change files when you ask" and the folders the user added for it
 * (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md). `asked` is false on an older setup that
 * has not been asked yet, so a chat asks once.
 */
export async function GET() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const home = readHome();
  return json({
    on: access?.liveWrites === true,
    asked: access?.liveWrites !== undefined,
    reads: access?.liveReads === true,
    picked: !!access?.agent,
    create: access?.autoCreateFiles === true,
    edit: access?.autoEditFiles === true,
    folders: writeFoldersOf(access).map((f) => ({ ...f, shown: shown(f.path, home) }))
  });
}

/**
 * { on }: turn it on or off; either answer counts as asked. { add: path }: add a folder for
 * changes, refused in plain words where it may not be added. { remove: path }: take one away.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    on?: unknown;
    add?: unknown;
    remove?: unknown;
    action?: unknown;
    allow?: unknown;
  };
  const mem = await memory();
  if (body.action !== undefined) {
    if ((body.action !== 'create' && body.action !== 'edit') || typeof body.allow !== 'boolean')
      error(400, 'Choose create or edit');
    const key = body.action === 'create' ? 'autoCreateFiles' : 'autoEditFiles';
    await mem.mergeSetting('access', { [key]: body.allow });
    return json({ ok: true });
  }
  if (typeof body.on === 'boolean') {
    await mem.mergeSetting('access', { liveWrites: body.on });
    return json({ ok: true });
  }
  const access = await mem.getSetting<AccessChoice>('access');
  // The list as it reads now, defaults included; a change saves it whole, so a removal sticks.
  const folders: WriteFolder[] = writeFoldersOf(access);
  if (typeof body.add === 'string') {
    const a = addable(body.add, access);
    if (!a.ok) return json({ ok: false, message: ADD_REFUSED[a.why] });
    if (!folders.some((f) => f.path === a.path))
      await mem.mergeSetting('access', {
        writeFolders: [...folders, { path: a.path, kind: a.kind }],
        writeDefaults: true
      });
    return json({ ok: true, folder: { path: a.path, kind: a.kind, shown: a.shown } });
  }
  if (typeof body.remove === 'string') {
    await mem.mergeSetting('access', {
      writeFolders: folders.filter((f) => f.path !== body.remove),
      writeDefaults: true
    });
    return json({ ok: true });
  }
  error(400, 'on, add or remove');
}
