import { json, error } from '@sveltejs/kit';
import { installedApps, desktopChoices } from '@uuli/platform';
import { macDesktop, worktreeDesktop } from '#lib/server/homes.ts';
import { appChoices } from '#lib/chats/worktree-apps.ts';

export async function GET() {
  if (worktreeDesktop())
    return json(desktopChoices(), {
      headers: { 'cache-control': 'no-store' }
    });
  if (!macDesktop()) error(404);
  const installed = await installedApps();
  return json(appChoices(installed.map((app) => app.bundle)), {
    headers: { 'cache-control': 'no-store' }
  });
}
