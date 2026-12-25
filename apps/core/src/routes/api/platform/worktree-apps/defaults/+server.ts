import { json, error } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { macDesktop, worktreeDesktop } from '#lib/server/homes.ts';
import { onboardingDefaults } from '#lib/server/developer-apps.ts';

export async function GET() {
  if (worktreeDesktop()) return json({}, { headers: { 'cache-control': 'no-store' } });
  if (!macDesktop()) error(404);
  return json(await onboardingDefaults(await memory()), {
    headers: { 'cache-control': 'no-store' }
  });
}
