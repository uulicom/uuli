import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { changeGrant, profilesForSettings } from '#lib/server/mcp-grants.ts';

export async function GET() {
  return json(await profilesForSettings(), { headers: { 'cache-control': 'no-store' } });
}

export async function POST({ request, url }) {
  if (
    request.headers.get('origin') !== url.origin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  )
    error(403, 'Use Settings.');
  const { id, level, fullText } = (await request.json()) ?? {};
  if (fullText !== undefined) {
    if (typeof fullText !== 'boolean' || level !== undefined || typeof id !== 'string')
      error(400, 'Choose one permission.');
    const mem = await memory();
    if ((await mem.getSetting<AccessChoice>('access'))?.privateMode) error(403, 'Private mode');
    if (!(await profilesForSettings()).some((row) => row.id === id)) error(404, 'Unknown profile.');
    await mem.setSetting('profile-text:' + id, fullText);
    if (!fullText)
      await (await import('#lib/server/coordination.ts')).invalidateProfileCoordination(id);
    return GET();
  }
  if (typeof id !== 'string' || !['read', 'changes', 'revoke'].includes(level))
    error(400, 'Choose a profile and permission.');
  if (
    level !== 'revoke' &&
    (await (await memory()).getSetting<AccessChoice>('access'))?.privateMode
  )
    error(403, 'Private mode');
  if (!(await changeGrant(id, level))) error(404, 'Reconnect this profile.');
  return GET();
}
