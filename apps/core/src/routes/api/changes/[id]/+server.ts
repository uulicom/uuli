import { here } from '#lib/server/words.ts';
import { mediaOf } from '#lib/server/live/media.ts';
import { logApproval } from '#lib/server/approval-history.ts';
import { shown } from '#lib/server/live/scope.ts';
import { readHome } from '#lib/server/homes.ts';
import { keepCardAction } from '#lib/server/chat-actions.ts';
import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { hashNow } from '#lib/server/live/journal.ts';
import { openBrowserFile, openItem, showInFolder } from '@uuli/platform';
import { lstatSync } from 'node:fs';
import {
  ANY_MAX_BYTES,
  ADD_REFUSED,
  addable,
  writeFoldersOf
} from '#lib/server/live/write-scope.ts';
import {
  answerFolder,
  applySet,
  checksWaiting,
  setsOf,
  discardSet,
  foldersAsked,
  getSet,
  mediaView,
  browserTarget,
  openTarget,
  pictureOf,
  setView,
  undoItem,
  undoSet
} from '#lib/server/live/changes.ts';

/** One change set as the page shows it, with each file's diff. */
export async function GET({ params, url }) {
  const set = getSet(params.id);
  if (!set) error(404);
  const media = url.searchParams.get('media');
  const id = media ?? url.searchParams.get('picture');
  if (url.searchParams.has('parent')) {
    const { resultItem, outputView } = await import('#lib/server/workflows/results.ts');
    const item = await resultItem(
      url.searchParams.get('parent')!,
      url.searchParams.get('line') ?? '',
      set,
      media ?? url.searchParams.get('output') ?? ''
    );
    if (!item) error(404);
    if (!media) {
      const { canCopyOutput } = await import('#lib/server/creations.ts');
      return json(
        { ...outputView(set, item), canCopy: canCopyOutput(item) },
        { headers: { 'cache-control': 'private, no-store' } }
      );
    }
  }
  if (id !== null) {
    const picture =
      media !== null
        ? await mediaOf(
            set,
            id,
            url.searchParams.get('v'),
            Number(url.searchParams.get('page') ?? 1)
          )
        : pictureOf(set, id);
    if (!picture) error(404);
    return new Response(new Uint8Array(picture.bytes), {
      headers: {
        'content-type': picture.type,
        ...('pages' in picture ? { 'x-page-count': String(picture.pages) } : {}),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
        'content-security-policy': "default-src 'none'; sandbox"
      }
    });
  }
  return json(setView(set));
}

/**
 * { apply: code, only?, continue? }: applies what waits, on the page's click with the one-time code the page
 * was given. Only a full Apply can resume explicitly paused checks.
 * { discard: code }: drops what waits. { undo: item }: puts
 * one change back; { undo: true }: every change of the set, newest first. { open: item } opens an
 * applied file in its default app and { show: item } shows it in Finder: only on the user's click
 * on the card, never from a tool (rule 4), and a file that runs when opened is only shown.
 * { saveIn: folder, yes }: the user's answer to "Let Uuli save in <folder>?" under the answer. Yes
 * adds it as an everyday write folder, through the same check as Settings, and its changes then wait
 * for Apply; No drops them.
 * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
 */
export async function POST({ params, request, url }) {
  const set = getSet(params.id);
  if (!set) error(404);
  async function refreshWorker() {
    if (!set?.workerTask || !set.message || set.items.some((item) => item.state === 'waiting'))
      return;
    const { restoreWorkflowInputs } = await import('#lib/server/workflows/input.ts');
    await restoreWorkflowInputs((await memory()).db);
  }
  const body = (await request.json()) as {
    apply?: unknown;
    continue?: unknown;
    discard?: unknown;
    only?: unknown;
    autoSave?: unknown;
    undo?: unknown;
    open?: unknown;
    browser?: unknown;
    revision?: unknown;
    show?: unknown;
    saveIn?: unknown;
    yes?: unknown;
  };
  if (url?.searchParams.has('parent')) {
    const { resultItem } = await import('#lib/server/workflows/results.ts');
    const actions = Object.keys(body).filter((k) => k !== 'revision');
    const id = body.browser ?? body.open ?? body.show;
    if (
      typeof id !== 'string' ||
      actions.length !== 1 ||
      !['browser', 'open', 'show'].includes(actions[0]) ||
      url.searchParams.get('output') !== id ||
      !(await resultItem(
        url.searchParams.get('parent')!,
        url.searchParams.get('line') ?? '',
        set,
        id
      ))
    )
      error(404);
  }
  if (
    body.continue !== undefined &&
    (typeof body.continue !== 'boolean' || body.apply === undefined)
  )
    error(400);
  if (typeof body.saveIn === 'string') {
    const folder = body.saveIn;
    if (!foldersAsked(set).includes(folder))
      return json({ ok: false, message: 'Nothing waits for that folder.' });
    if (body.yes === true) {
      const mem = await memory();
      const access = await mem.getSetting<AccessChoice>('access');
      const a = addable(folder, access);
      if (!a.ok) return json({ ok: false, message: ADD_REFUSED[a.why] });
      const folders = writeFoldersOf(access);
      if (!folders.some((f) => f.path === a.path))
        await mem.mergeSetting('access', {
          writeFolders: [...folders, { path: a.path, kind: 'everyday' }],
          writeDefaults: true
        });
    }
    const display = shown(folder, readHome());
    const item = set.items.find((i) => i.folder === folder);
    const changes = answerFolder(set, folder, body.yes === true);
    if (changes)
      await logApproval(
        set.chat,
        'write-folder',
        body.yes === true ? 'allowed' : 'declined',
        'always'
      );
    if (changes && set.message && item)
      await keepCardAction(
        set.chat,
        set.message,
        'folder:' + set.id + ':' + item.id,
        body.yes === true
          ? 'You let Uuli save files in ' + display + '.'
          : 'You declined file access to ' + display + '.'
      );
    if (changes) await refreshWorker();
    return json({ ok: true, changes });
  }
  if (typeof body.browser === 'string') {
    const item = set.items.find((i) => i.id === body.browser);
    const path = item && browserTarget(item);
    if (!path || !item || !item.last || body.revision !== mediaView(item)?.revision)
      return json({ ok: false, message: 'This saved version is no longer available.' });
    const ok = await openBrowserFile(path, () => {
      try {
        return (
          browserTarget(item) === path &&
          lstatSync(path).size <= ANY_MAX_BYTES &&
          hashNow(path) === item.last
        );
      } catch {
        return false;
      }
    });
    return json(
      ok
        ? { ok: true }
        : {
            ok: false,
            message: `Could not open this saved version. Check the file in ${here.fileManager}.`
          }
    );
  }
  for (const how of ['open', 'show'] as const) {
    const id = body[how];
    if (typeof id !== 'string') continue;
    const item = set.items.find((i) => i.id === id);
    const t = item ? openTarget(item) : null;
    if (!t) return json({ ok: false, message: 'That file is not there any more.' });
    if (how === 'open' && !t.open)
      return json({
        ok: false,
        message: 'This kind of file runs when opened, so Uuli only shows it.'
      });
    const done = how === 'open' ? await openItem(t.path) : await showInFolder(t.path);
    return json(
      done === true
        ? { ok: true }
        : { ok: false, message: 'This computer could not open it just now.' }
    );
  }
  if (
    body.only !== undefined &&
    (!Array.isArray(body.only) ||
      !body.only.length ||
      !body.only.every((id) => typeof id === 'string'))
  )
    error(400, 'Choose the files to review.');
  const only = body.only as string[] | undefined;
  if (body.apply !== undefined) {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    if (access?.liveWrites !== true)
      return json({ ok: false, message: '"Let Uuli change files when you ask" is off.' });
    // Only the server can identify a paused check. A client cannot supply a
    // chat, an answer, a command or a continuation prompt.
    const count =
      !set.workerTask && body.continue === true && !body.autoSave ? checksWaiting(set) : 0;
    const fullBatch =
      !only ||
      (only.length === count &&
        set.items.every((i) => i.state !== 'waiting' || only.includes(i.id)));
    const answer = count && fullBatch ? set.message : null;
    const result = applySet(set, body.apply, access, only, body.autoSave === true);
    if (result.ok) {
      await logApproval(set.chat, 'file-change', 'allowed');
      if (body.autoSave === true) await logApproval(set.chat, 'file-saving', 'allowed', 'session');
    }
    await refreshWorker();
    if (body.continue === true) {
      let continued = false;
      if (
        answer &&
        result.ok &&
        result.applied === count &&
        result.skipped === 0 &&
        !setsOf(set.chat).some(
          (other) => other.message === answer && other.items.some((i) => i.state !== 'applied')
        )
      ) {
        const { continueTurn } = await import('#lib/server/chats.ts');
        continued = await continueTurn(
          set.chat,
          answer,
          'The reviewed file changes were applied. Continue with the requested tests or checks. Command permissions are unchanged.'
        );
      }
      return json({ ...result, continued });
    }
    return json(result);
  }
  if (body.discard !== undefined) {
    const result = discardSet(set, body.discard, only);
    if (result.ok) await logApproval(set.chat, 'file-change', 'declined');
    await refreshWorker();
    return json(result);
  }
  if (body.undo === true) return json({ ok: true, ...(await undoSet(set)) });
  if (typeof body.undo === 'string') {
    const item = set.items.find((i) => i.id === body.undo);
    if (!item) error(404);
    return json(await undoItem(set, item));
  }
  error(400, 'apply, discard, undo, open or show');
}
