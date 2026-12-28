import { previewsRunning } from '#lib/server/live/dev-server.ts';
import { queueIdle } from '#lib/server/workflows/runtime.ts';
import { liveDecisionsPending } from '#lib/server/ai/permits.ts';
import { supervisedWork } from '#lib/server/live/session-supervisor.ts';
import { record } from '#lib/server/diagnostics.ts';
import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { memory } from '@uuli/memory';
import { DesktopUpdates, updateGate, type Preferences } from '#lib/server/updates.ts';
import { fromShell } from '#lib/server/sign-in.ts';
import { chatsRunning } from '#lib/server/chats.ts';
import { sendsPending } from '#lib/server/ready/index.ts';
import { revealBusy } from '#lib/server/pipeline.ts';
import { commandsRunning } from '#lib/server/live/guard.ts';

const setting = process.platform === 'darwin' ? 'mac-updates' : 'desktop-updates';
let controller: Promise<DesktopUpdates> | undefined;
function updates() {
  const version = process.env.UULI_UPDATER ?? '';
  return (controller ??= (async () =>
    new DesktopUpdates(
      version,
      version ? await (await memory()).getSetting<Preferences>(setting) : null,
      process.platform === 'linux'
    ))().catch((e) => {
    controller = undefined;
    throw e;
  }));
}

function busy() {
  return (
    supervisedWork() ||
    previewsRunning() ||
    !queueIdle() ||
    liveDecisionsPending() ||
    updateGate.writes > 0 ||
    chatsRunning() ||
    sendsPending() ||
    !!commandsRunning() ||
    revealBusy()
  );
}

export const GET: RequestHandler = async () =>
  json((await updates()).view, { headers: { 'cache-control': 'no-store' } });

export const POST: RequestHandler = async ({ request }) => {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const u = await updates();
  if (!u.view.current) error(404);
  const body = await request.json();
  if (!body || typeof body !== 'object') error(400);
  const { phase, version, action, auto, hour } = body;
  if (request.headers.has('x-uuli-shell') || phase !== undefined) {
    if (!fromShell(request)) error(403);
    if (
      !['idle', 'current', 'failed', 'available', 'ready', 'confirm', 'downloading'].includes(phase)
    )
      error(400);
    if (
      ['available', 'ready', 'confirm', 'downloading'].includes(phase)
        ? typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)
        : version !== null
    )
      error(400);
    const { progress, failure } = body;
    if (
      progress != null &&
      (phase !== 'downloading' ||
        (progress.percent !== null &&
          (!Number.isInteger(progress.percent) ||
            progress.percent < 0 ||
            progress.percent > 100)) ||
        typeof progress.detail !== 'string' ||
        progress.detail.length > 100 ||
        typeof progress.note !== 'string' ||
        progress.note.length > 120)
    )
      error(400);
    if (
      failure != null &&
      (phase !== 'failed' || typeof failure !== 'string' || failure.length > 160)
    )
      error(400);
    const before = u.view.phase;
    const answer = u.report(
      phase,
      version,
      phase !== 'downloading' && (body.terminals > 0 || busy()),
      Date.now(),
      { progress, failure }
    );
    if (before !== u.view.phase)
      record(
        'update.phase',
        { phase: u.view.phase, version: u.view.version },
        u.view.phase === 'failed' ? 'error' : 'info'
      );
    if (phase === 'confirm' && answer.install) updateGate.restartingUntil = Date.now() + 10000;
    return json(answer);
  }
  if (action === 'preferences') {
    if (typeof auto !== 'boolean' || !Number.isInteger(hour) || hour < 0 || hour > 23) error(400);
    await (await memory()).setSetting(setting, { auto, hour });
    Object.assign(u.view, { auto, hour });
  } else if (!u.choose(action, version)) error(409);
  return json(u.view);
};
