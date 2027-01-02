import { error, json } from '@sveltejs/kit';
import { catalog, refreshProfile } from '#lib/server/chat-models.ts';
import { revokePages } from '#lib/server/live/page-access.ts';
import { supportsAuto } from '#lib/chats/models.ts';
import { memory } from '@uuli/memory';
import { resolvedFolder } from '#lib/server/folder-defaults.ts';
import { folderModeScope, folderOffer, modeScope } from '#lib/server/live/mode.ts';
import { saveChatChoice } from '#lib/server/chat-model-change.ts';

export async function GET({ url }) {
  const chat = url.searchParams.get('chat') || undefined;
  if (url.searchParams.has('scope')) {
    const headers = { 'cache-control': 'no-store' };
    if (chat) return json(await modeScope(chat), { headers });
    const folder = url.searchParams.get('folder');
    if (!folder?.trim()) error(404);
    const { db } = await memory();
    return json(await folderModeScope(db, await resolvedFolder(db, folder)), { headers });
  }
  const result = await catalog(chat);
  const profile = result.profiles.find((p) => p.id === (result.choice?.profile ?? result.primary));
  const offer =
    chat && profile && supportsAuto(profile.cli) && !result.choice?.mode
      ? await folderOffer(chat, profile.id)
      : undefined;
  return json({ ...result, offer }, { headers: { 'cache-control': 'no-store' } });
}

// Only a page card can grant access. This control can only revoke it.
export async function DELETE({ request }) {
  const { chat, profile, scope } = (await request.json().catch(() => null)) ?? {};
  if (
    typeof profile !== 'string' ||
    !/^[a-f0-9]{32}$/.test(profile) ||
    (scope !== 'chat' && scope !== 'always') ||
    (scope === 'chat' && (typeof chat !== 'string' || !chat))
  )
    error(400);
  if (!(await revokePages(profile, chat, scope))) error(409);
  return json({ ok: true });
}

export async function POST({ request }) {
  const body = await request.json().catch(() => null);
  if (body?.refresh !== undefined) {
    if (typeof body.refresh !== 'string' || !/^[a-f0-9]{32}$/.test(body.refresh)) error(400);
    return json({ ok: await refreshProfile(body.refresh) });
  }
  return json(await saveChatChoice(body ?? {}));
}
