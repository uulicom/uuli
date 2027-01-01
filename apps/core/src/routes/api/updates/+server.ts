import { review, restartJobs } from '#lib/server/restart.ts';
import { previewsRunning } from '#lib/server/live/dev-server.ts';
import { queueIdle } from '#lib/server/workflows/runner.ts';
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
let saving = false;
let controller: Promise<DesktopUpdates> | undefined;
function updates() {
  const version = process.env.UULI_UPDATER ?? '';
  return (controller ??= (async () => {
    const prefs = version ? await (await memory()).getSetting<Preferences>(setting) : null;
    return new DesktopUpdates(
      version,
      process.platform === 'darwin' || !prefs ? prefs : { ...prefs, channel: 'stable' },
      process.platform === 'linux'
    );
  })().catch((e) => {
    controller = undefined;
    throw e;
  }));
}

function busy() {
  return (
    review.stopping ||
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

const collect = () => restartJobs(busy);
async function status(u: DesktopUpdates, reviewing: boolean) {
  const work =
    reviewing && u.view.phase === 'ready'
      ? (await collect()).map(({ stop, ...job }) => ({ ...job, stoppable: !!stop }))
      : undefined;
  return json({ ...u.view, work }, { headers: { 'cache-control': 'no-store' } });
}
export const GET: RequestHandler = async ({ url }) =>
  status(await updates(), url.searchParams.has('review'));

export const POST: RequestHandler = async ({ request }) => {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const u = await updates();
  if (!u.view.current) error(404);
  const body = await request.json();
  if (!body || typeof body !== 'object') error(400);
  if (saving) error(409);
  const { phase, version, action, auto, hour } = body;
  if (request.headers.has('x-uuli-shell') || phase !== undefined) {
    if (!fromShell(request)) error(403);
    const alpha = u.view.channel === 'alpha';
    if ((body.alpha === true) !== alpha) return json({ resetAlpha: alpha });
    if (
      !['idle', 'current', 'failed', 'available', 'ready', 'confirm', 'downloading'].includes(phase)
    )
      error(400);
    if (
      ['available', 'ready', 'confirm', 'downloading'].includes(phase)
        ? typeof version !== 'string' ||
          !/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(version) ||
          (!alpha && version.includes('-'))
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
    if (phase === 'ready' && (!Array.isArray(body.tabs) || body.terminals !== body.tabs.length))
      error(400);
    // End only tabs from a signed inventory. Never install in a stop response.
    if (phase !== 'confirm') {
      const ending = review.report(
        phase === 'ready' ? version : null,
        phase === 'ready' ? body.tabs : []
      );
      if (ending) return json(ending);
    }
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
  if (review.stopping) error(409);
  if (action === 'now' || action === 'review') {
    if (u.view.phase !== 'ready' || version !== u.view.version) error(409);
    if (action === 'review' || busy() || review.terminals().length) return status(u, true);
  }
  if (action === 'stop' || action === 'stop-all') {
    if (!(await review.stop(u, version, body.keys, action === 'stop-all', collect))) error(409);
    return status(u, action === 'stop');
  }
  if (action === 'preferences') {
    if (typeof auto !== 'boolean' || !Number.isInteger(hour) || hour < 0 || hour > 23) error(400);
    const channel = body.channel === undefined ? u.view.channel : body.channel;
    if (channel !== 'stable' && !(channel === 'alpha' && process.platform === 'darwin')) error(400);
    const changed = channel !== u.view.channel;
    if (changed && ['installing', 'downloading'].includes(u.view.phase)) error(409);
    saving = true;
    try {
      const prefs = { auto, hour, channel };
      await (await memory()).setSetting(setting, prefs);
      if (changed) review.report(null);
      u.setPreferences(prefs);
      if (changed) record('update.channel', { channel, ok: true });
    } catch (e) {
      if (changed) record('update.channel', { channel, ok: false }, 'error');
      throw e;
    } finally {
      saving = false;
    }
  } else if (!u.choose(action === 'wait' ? 'now' : action, version)) error(409);
  if (action === 'later') review.cancel();
  return json(u.view);
};
