import { error, json } from '@sveltejs/kit';
import type { AccessChoice, WriteFolder } from '@uuli/contract';
import { available, chooseProjectFolder, isUnavailable } from '@uuli/platform';
import { memory } from '@uuli/memory';
import { workDefault } from '#lib/server/folder-defaults.ts';
import { readHome } from '#lib/server/homes.ts';
import { record } from '#lib/server/diagnostics.ts';
import { changeBytes, KEEP_DAYS } from '#lib/server/live/journal.ts';
import { savingKey, chatField, fileSaving } from '#lib/server/live/file-saving.ts';
import { shown } from '#lib/server/live/scope.ts';
import { ADD_REFUSED, addable, writeFoldersOf } from '#lib/server/live/write-scope.ts';

const canChooseProject = () =>
  available('choose-folder') && !!readHome() && !process.env.UULI_SCAN_HOME;
let choosing = false;

/**
 * "Let Uuli change files when you ask" and the folders the user added for it
 * (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md). `asked` is false on an older setup that
 * has not been asked yet, so a chat asks once.
 */
export async function GET(event?: { url: URL }) {
  if (event?.url.searchParams.has('storage'))
    return json({ bytes: await changeBytes(), days: KEEP_DAYS });
  const chat = event?.url.searchParams.get('chat') || undefined;
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const home = readHome();
  return json({
    canChooseProject: canChooseProject(),
    on: access?.liveWrites === true,
    asked: access?.liveWrites !== undefined,
    reads: access?.liveReads === true,
    picked: !!access?.agent,
    isolated: (await (await memory()).getSetting<boolean>(workDefault)) === true,
    create: access?.autoCreateFiles === true,
    edit: access?.autoEditFiles === true,
    folders: await Promise.all(
      writeFoldersOf(access).map(async (f) => ({
        ...f,
        shown: shown(f.path, home),
        ...(await fileSaving(f.path, chat))
      }))
    )
  });
}

/**
 * { on }: turn it on or off; either answer counts as asked. { add: path }: add a folder for
 * changes, refused in plain words where it may not be added. { remove: path }: take one away.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    chooseProject?: unknown;
    isolated?: unknown;
    on?: unknown;
    add?: unknown;
    remove?: unknown;
    action?: unknown;
    allow?: unknown;
    saving?: unknown;
    folder?: unknown;
    chat?: unknown;
  };
  const mem = await memory();
  // Picking a path only updates the editor. It never adds a write grant.
  if (body.chooseProject === true) {
    if (!canChooseProject()) error(403);
    if (choosing) error(409);
    choosing = true;
    try {
      const path = await chooseProjectFolder();
      if (path === null) return json({ project: null });
      if (isUnavailable(path)) error(400);
      const root = addable(path, await mem.getSetting<AccessChoice>('access'));
      return json(root.ok ? { project: root.shown } : { message: ADD_REFUSED[root.why] });
    } finally {
      choosing = false;
    }
  }
  if (body.isolated !== undefined) {
    if (typeof body.isolated !== 'boolean') error(400);
    await mem.setSetting(workDefault, body.isolated);
    return json({ ok: true });
  }
  if (body.saving !== undefined) {
    const { saving, folder, chat } = body;
    if (
      (saving !== 'ask' && saving !== 'chat' && saving !== 'always') ||
      typeof folder !== 'string' ||
      (chat !== undefined && (typeof chat !== 'string' || !chat)) ||
      (saving === 'chat' && !chat)
    )
      error(400, 'Choose a file permission and folder.');
    try {
      const access = await mem.getSetting<AccessChoice>('access');
      const allowed = writeFoldersOf(access).some(
        (f) => f.path === folder && f.kind === 'everyday'
      );
      const root = addable(folder, access);
      if (
        !allowed ||
        (saving !== 'ask' &&
          (!access?.liveReads ||
            !access.liveWrites ||
            access.privateMode ||
            !root.ok ||
            root.kind !== 'everyday' ||
            root.path !== folder))
      )
        error(409, 'Choose an available everyday folder with file access enabled.');
      if (chat && !(await mem.db.query('select 1 from chats where id=$1', [chat])).rows.length)
        error(404, 'Chat not found.');
      const key = savingKey(folder);
      if (chat)
        await mem.mergeSetting(key, {
          [chatField(chat)]: saving !== 'ask',
          ...(saving === 'always' ? { all: true } : {})
        });
      else await mem.setSetting(key, { all: saving === 'always' });
      record('chat.fileSaving', {
        mode: saving,
        scope: chat && saving !== 'always' ? 'chat' : 'all',
        outcome: 'saved'
      });
      return json({ ok: true });
    } catch (e) {
      record(
        'chat.fileSaving',
        { mode: saving, scope: chat && saving !== 'always' ? 'chat' : 'all', outcome: 'failed' },
        'error'
      );
      throw e;
    }
  }
  if (body.action !== undefined) {
    if ((body.action !== 'create' && body.action !== 'edit') || typeof body.allow !== 'boolean')
      error(400, 'Choose create or edit');
    const key = body.action === 'create' ? 'autoCreateFiles' : 'autoEditFiles';
    await mem.mergeSetting('access', { [key]: body.allow });
    return json({ ok: true });
  }
  if (typeof body.on === 'boolean') {
    if (!body.on) await mem.db.query("delete from settings where key like 'file-saving:%'");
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
    await mem.db.query('delete from settings where key=$1', [savingKey(body.remove)]);
    await mem.mergeSetting('access', {
      writeFolders: folders.filter((f) => f.path !== body.remove),
      writeDefaults: true
    });
    return json({ ok: true });
  }
  error(400, 'on, add or remove');
}
