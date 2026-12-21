import { json, error } from '@sveltejs/kit';
import { installedApps } from '@uuli/platform';
import { macDesktop } from '#lib/server/homes.ts';
import { appChoices } from '#lib/chats/worktree-apps.ts';

export async function GET() {
  if (!macDesktop()) error(404);
  const installed = await installedApps();
  return json(appChoices(installed.map((app) => app.bundle)), {
    headers: { 'cache-control': 'no-store' }
  });
}
