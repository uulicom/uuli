import { error, json } from '@sveltejs/kit';
import { memory, uuliHome } from '@uuli/memory';
import { chatsRunning } from '#lib/server/chats.ts';
import { shutdown } from '#lib/server/connections/hub.ts';
import { desktopDev } from '#lib/server/homes.ts';
import { previewsRunning } from '#lib/server/live/dev-server.ts';
import { commandsRunning } from '#lib/server/live/guard.ts';
import { currentRunId, getRun } from '#lib/server/pipeline.ts';
import { updateGate } from '#lib/server/updates.ts';
import { DEV_RESET_EXIT, requestDevReset } from '#lib/server/dev-reset.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
  if (!import.meta.env.DEV || !desktopDev() || process.env.UULI_APP !== '1') error(404);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const body = await request.json().catch(() => null);
  if (body?.confirm !== 'RESET DEV') error(400);

  // The current POST counts as one write. Keep the profile intact while work is active.
  const run = currentRunId();
  if (
    (run && !getRun(run)?.done) ||
    chatsRunning() ||
    previewsRunning() ||
    commandsRunning() ||
    updateGate.writes > 1
  )
    error(409);
  requestDevReset(uuliHome());
  updateGate.restartingUntil = Infinity;
  // Allow the confirmation response to reach the window, then let the existing
  // Dev supervisor restart this core and navigate the same window to onboarding.
  setTimeout(async () => {
    const exit = () => process.exit(DEV_RESET_EXIT);
    setTimeout(exit, 5000).unref();
    await Promise.allSettled([shutdown(), memory().then((mem) => mem.close())]);
    exit();
  }, 500);
  return json({ restarting: true });
};
