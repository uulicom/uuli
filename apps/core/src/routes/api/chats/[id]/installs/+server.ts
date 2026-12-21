import { logApproval } from '#lib/server/approval-history.ts';
import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { keepCardAction } from '#lib/server/chat-actions.ts';
import { continueTurn, getChat } from '#lib/server/chats.ts';
import {
  dismissInstall,
  getInstall,
  installCode,
  installsOf,
  installView,
  runInstall,
  uninstall
} from '#lib/server/live/installs.ts';

/**
 * The installs a chat's AI asked for, each with its card (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
 * One that waits carries a fresh one-time Install code, given only here, to the page.
 */
export async function GET({ params }) {
  if (!(await getChat(params.id))) error(404);
  const installs = installsOf(params.id).map((i) => ({
    ...installView(i),
    ...(i.state === 'waiting' ? { code: installCode(i.id) } : {})
  }));
  return json({ installs });
}

/**
 * { install: id, code }: runs a waiting install on the user's click, with the page's one-time code.
 * { dismiss: id }: not now. { uninstall: id }: the manager's own uninstall of what Uuli installed.
 */
export async function POST({ params, request }) {
  if (!(await getChat(params.id))) error(404);
  const body = (await request.json()) as Record<string, unknown>;
  const id = [body.install, body.dismiss, body.uninstall].find((v) => typeof v === 'string');
  if (typeof id !== 'string') error(400, 'install, dismiss or uninstall');
  const item = getInstall(id);
  if (!item || item.chat !== params.id) error(404);
  if (typeof body.install === 'string') {
    if (typeof body.code !== 'string')
      return json({ ok: false, message: 'Press Install on the card.' });
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const r = await runInstall(id, { click: body.code }, access);
    if (
      r.ok &&
      body.continue === true &&
      item.message &&
      ['installed', 'there'].includes(r.item.state)
    )
      await continueTurn(
        params.id,
        item.message,
        'The requested tool is installed. Check its version if needed.'
      );
    return json(
      r.ok ? { ok: true, install: installView(r.item) } : { ok: false, message: r.message }
    );
  }
  if (typeof body.dismiss === 'string') {
    const ok = item.state === 'waiting' && dismissInstall(id);
    if (ok) await logApproval(params.id, 'install', 'declined');
    if (ok && item.message)
      await keepCardAction(
        params.id,
        item.message,
        'install:' + id,
        'You declined to install ' + item.name + '.'
      );
    return json({ ok });
  }
  const r = await uninstall(id);
  return json(
    r.ok ? { ok: true, install: installView(r.item) } : { ok: false, message: r.message }
  );
}
