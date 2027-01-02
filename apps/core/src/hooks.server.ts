// The core's server hooks.
//
// In the Mac app the server quits with its supervisor, on SIGTERM,
// once adapter-node has closed the HTTP server, and when the app's stdin pipe
// closes, which happens however the app ends, Force Quit included. The shell
// side of this is apps/desktop/CLAUDE.md. Under `vite dev` neither applies.
//
// Every request needs the Uuli window's key, from the shell's first line on stdin or made here
// (`lib/server/sign-in.ts`); the server serves nothing until it knows it.
import '#lib/server/developer-env.ts';
import { startupStep, startupIssue } from '#lib/server/startup.ts';
import { voiceTrace } from '#lib/server/voice-trace.ts';
import { history, record, framesOf } from '#lib/server/diagnostics.ts';
import { prepareTelemetry } from '#lib/server/telemetry.ts';
import { environment, sampleResources, consumeNative } from '#lib/server/diagnostic-environment.ts';
import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { cancelWorkRequests } from '#lib/server/live/work-wait.ts';
import { updateGate } from '#lib/server/updates.ts';
import { maintainMemory, expireText } from '#lib/server/expire.ts';
import { closeMemoryIfOpen, memory, observeDatabase, memoryEngine } from '@uuli/memory';
import { startAbilities } from '#lib/server/abilities/run.ts';
import { primeOwnSetup } from '#lib/server/agent-tools.ts';
import { foreignHost } from '#lib/server/local-only.ts';
import { fromShell, lock, startSignIn } from '#lib/server/sign-in.ts';
import { restoreDevPage, whileCommandsRun, commandsRunning } from '#lib/server/live/guard.ts';
import { recoverPreviewProcesses, shutdownPreviews } from '#lib/server/live/preview-process.ts';
import { connectionLifetime } from '#lib/server/connections/lifetime.ts';
import { recoverPreviewFiles } from '#lib/server/live/preview-files.ts';
import { prune } from '#lib/server/live/journal.ts';
import { restoreLocalModels } from '#lib/server/model-packs.ts';
import { disconnectPhones, phoneSettings, relayTarget } from '#lib/server/remote/lifetime.ts';
import { useSavedEmbedder } from '#lib/server/embedder.ts';
import { releaseHeld } from '#lib/server/ready/index.ts';
import { startPulls } from '#lib/server/live/pull-watch.ts';
import { startPriceChecks } from '#lib/server/ai/price-updates.ts';
import { startWatcher } from '#lib/server/watch/sweep.ts';
import { answering, watchStalls } from '#lib/server/timing.ts';
import {
  desktopDev,
  accountDesktop,
  isScratchCopy,
  macDesktop,
  worktreeDesktop
} from '#lib/server/homes.ts';
import { memorySecrets, trashFiles, useSecretStore } from '@uuli/platform';

// A scratch copy keeps its secrets in this process: it never reads or writes the Mac's Keychain,
// so no key of the owner's (an ElevenLabs key and its voices) shows in an invented person's copy.
if (desktopDev() || isScratchCopy()) {
  const daily =
    import.meta.env?.DEV &&
    process.platform === 'darwin' &&
    process.env.VITE_UULI_DESKTOP_DEV === 'daily' &&
    process.env.UULI_APP === '1' &&
    !process.env.UULI_SCAN_HOME;
  useSecretStore(
    memorySecrets(),
    daily
      ? ['ai.uuli.project.dev', 'ai.uuli.connection', 'ai.uuli.remote.dev']
      : worktreeDesktop() && process.env.VITE_UULI_DESKTOP_DEV === 'daily'
        ? ['ai.uuli.remote.dev']
        : undefined
  );
}

// The initial queue scan uses memory. Only the scan, not the workers it launches,
// needs to finish before reporting ready or closing the database.
let startupScan: Promise<void> | undefined;
if (process.env.UULI_APP === '1') {
  // The allocator has read its launch setting. Keep it out of tools the user runs.
  if (process.platform === 'darwin') delete process.env.MallocLargeCache;
  const shell = globalThis as typeof globalThis & { uuliClosingHooks?: boolean };
  if (!shell.uuliClosingHooks) {
    shell.uuliClosingHooks = true;
    let closing: Promise<unknown> | undefined;
    const shutdown = async () => {
      cancelWorkRequests();
      disconnectPhones();
      await Promise.allSettled([shutdownPreviews(), connectionLifetime.shutdown?.()]);
      await startupScan;
      await closeMemoryIfOpen();
    };
    const shutdownServices = () => {
      if (!closing) {
        // Leave time for the shell to detach the vault before its stop deadline.
        let timer: ReturnType<typeof setTimeout>;
        const deadline = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 8000);
        });
        closing = Promise.race([shutdown(), deadline])
          .catch(() => console.error('uuli: shutdown failed'))
          .finally(() => clearTimeout(timer));
      }
      return closing;
    };
    const quit = () => void shutdownServices().finally(() => process.exit(0));
    process.once('sveltekit:shutdown', quit);
    process.stdin.once('close', quit).resume();
    process.once('beforeExit', () => void shutdownServices());
    for (const signal of ['SIGINT', 'SIGTERM'] as const)
      process.prependOnceListener(signal, () => {
        if (process.listenerCount(signal)) void shutdownServices();
        else quit();
      });
  }
}

// The window's key, before any request is served: in the app the shell's first line on stdin.
const gDiagnostics = globalThis as unknown as { uuliDiagnosticsStarted?: boolean };
startupStep('signIn');
try {
  await startSignIn();
} catch (error) {
  startupIssue(error);
  throw error;
}
let beginReporting: ReturnType<typeof prepareTelemetry>;
if (history() && !gDiagnostics.uuliDiagnosticsStarted) {
  gDiagnostics.uuliDiagnosticsStarted = true;
  beginReporting = prepareTelemetry(history()!);
  try {
    if (history()?.interrupted()) record('app.interrupted', {}, 'warn');
  } catch {}
  record('app.start', environment());
  observeDatabase((event) =>
    record(
      'database.operation',
      { ...event, engine: memoryEngine() },
      event.failed ? 'error' : event.operation === 'fallback' || event.ms > 1000 ? 'warn' : 'info'
    )
  );
  consumeNative();
  void sampleResources();
  setInterval(() => void sampleResources(), 5 * 60_000).unref();
  process.on('uncaughtExceptionMonitor', (error) =>
    record('core.exception', {}, 'error', framesOf(error))
  );
  process.once('exit', (code) => {
    if (!code) record('app.stop', {});
  });
}
// A development reload is still the same process. Honor a pending reset only on restart.
const g = globalThis as unknown as { uuliPruneClock?: ReturnType<typeof setInterval> };
if (!g.uuliPruneClock) {
  if (macDesktop()) {
    await recoverPreviewProcesses();
    recoverPreviewFiles();
  }
  startupStep('memory');
  try {
    await maintainMemory();
  } catch (error) {
    startupIssue(error);
    throw error;
  }
}

// No request outlives the server, so a ledger row still open as it starts will never get an
// answer, and it now reads "No answer". The server waits for this before it starts its clocks or
// serves a request, so no request it sends is caught by it. It runs with the clocks stopped too.
startupStep('requests');
try {
  await (await memory()).finishOpenEgress();
  const { recover } = await import('#lib/server/workflows/runner.ts');
  const { activeChats, pruneEmptyChats } = await import('#lib/server/chats.ts');
  void beginReporting?.(() => !Object.keys(activeChats()).length).catch(() => {});
  await recover((await memory()).db, Object.keys(activeChats()));
  await (await import('#lib/server/workflows/wakeups.ts')).recoverWakeups((await memory()).db);
  if (!g.uuliPruneClock) {
    const { restoreQuestions } = await import('#lib/server/ai/recovery.ts');
    await restoreQuestions();
    await (await import('#lib/server/coordination.ts')).resumeExchanges();
    // Allow restored windows to announce their current chat before the first sweep.
    if (process.env.UULI_NO_WATCH !== '1') {
      setInterval(() => {
        void pruneEmptyChats().catch(() => console.error('uuli: could not expire empty chats'));
      }, 5 * 60_000).unref();
    }
  }
  const { drain } = await import('#lib/server/workflows/runner.ts');
  startupScan = drain().catch((e) => {
    record('startup.failed', {}, 'error', framesOf(e));
    console.error('uuli: startup failed');
  });
} catch (e) {
  record('startup.failed', {}, 'error', framesOf(e));
  console.error('uuli: startup failed');
}

// The model Uuli reads meaning with: the saved choice, before anything embeds.
startupStep('search');
try {
  const chosen = await useSavedEmbedder();
  // An update can start on Home. Restore the chosen model before background work.
  void restoreLocalModels(chosen).catch(() => {});
} catch (e) {
  record('startup.failed', {}, 'error', framesOf(e));
  console.error('uuli: startup failed');
}

// A reply held for Undo when Uuli stopped has no timer now: it is ready again, never sent unseen,
// and one handed to Messages then is marked unknown, never sent twice.
startupStep('drafts');
try {
  await releaseHeld();
} catch (e) {
  record('startup.failed', {}, 'error', framesOf(e));
  console.error('uuli: startup failed');
}

// Every stall of the server's thread is written to the timing log, in a run or not, so a
// regression shows (docs/decisions/2026-12-08_the-server-never-holds-its-thread.md).
watchStalls();

// The server's clocks. The watcher's read nothing until the user turns
// collection on, and nothing during a breather. The abilities' read only Uuli's own list,
// so they run through a breather too. UULI_NO_WATCH=1 keeps both stopped.
if (process.env.UULI_NO_WATCH !== '1') {
  startWatcher();
  startPulls();
  startAbilities();
}

// What a chat's changes keep for Undo goes after 30 days: at start and once a day. The file as it
// was before a delete goes to the Trash instead (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md).
if (!g.uuliPruneClock) {
  const pruneChanges = () => {
    void import('#lib/server/live/worktree-tools.ts')
      .then((m) => m.pruneWorktrees())
      .catch(() => console.error('uuli: could not check retained worktrees'));
    void prune((paths) => trashFiles(paths));
    void import('#lib/server/live/checkpoints.ts').then(({ scheduleCheckpointPrune }) =>
      scheduleCheckpointPrune()
    );
  };
  pruneChanges();
  g.uuliPruneClock = setInterval(() => {
    pruneChanges();
    void expireText().catch(() => console.error('uuli: could not expire old source text'));
  }, 86_400_000);
  g.uuliPruneClock.unref();
  if (process.env.UULI_NO_WATCH !== '1') startPriceChecks();
}

// Development only: with UULI_STAND_IN_AI=1 every call to the AI app goes to a
// stand-in that streams invented steps, for screenshots on a scratch server. Nothing is sent.
if (process.env.UULI_STAND_IN_AI === '1' && import.meta.env?.DEV)
  (await import('#lib/server/ai/stand-in.ts')).useStandInAi();

// What the AI app the user picked can leave out of a call, read now so Settings and the first call
// do not wait for it. An answer is kept for the life of the process, but a read that failed only
// for ten minutes (`OWN_SETUP_RETRY_MS`): the next use after that reads again. It runs with the
// clocks stopped too: Settings needs it either way.
void primeOwnSetup().catch((e: unknown) => console.error('uuli: startup failed'));
await startupScan;
startupStep('ready');
if (process.env.UULI_APP === '1') {
  void memory()
    .then(async (mem) => {
      const pref = await mem.getSetting<{ profile?: string }>(phoneSettings);
      const relay =
        relayTarget && (await mem.getSetting<{ profile?: string }>(relayTarget.profile));
      if (pref?.profile || relay?.profile)
        await (await import('#lib/server/remote/service.ts')).resumePhones();
    })
    .catch(() => record('phone.action', { operation: 'start', outcome: 'failed' }, 'warn'));
}

// A request path, exception or stack can contain personal data.
export const handleError: HandleServerError = ({ kind, error }) => {
  if (kind === 'unknown') {
    record('request.failed', {}, 'error', framesOf(error));
    console.error('uuli: request failed');
  }
};

// A request addressed to any name but this Mac's is refused before any route runs, and so is one
// without the Uuli window's key (`sign-in.ts`). While a work session's command runs, only pages
// opened before it are answered (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md).
import { heardOn } from '#lib/server/live/turn.ts';

export const handle: Handle = async ({ event, resolve }) => {
  heardOn(event.url);
  if (
    event.url.pathname === '/api/connections/callback' &&
    event.request.method === 'GET' &&
    (macDesktop() || accountDesktop()) &&
    !foreignHost(event.request)
  )
    return (await import('#lib/server/connections/oauth.ts')).callback(event.url);
  const denied = foreignHost(event.request) ?? lock(event);
  if (
    import.meta.env?.DEV &&
    process.env.VITE_UULI_DESKTOP_DEV === 'daily' &&
    process.env.UULI_APP === '1'
  ) {
    if (
      !denied &&
      event.url.pathname === '/api/health' &&
      event.url.searchParams.has('dev-build')
    ) {
      const { readFileSync, writeFileSync } = await import('node:fs');
      const { join, resolve } = await import('node:path');
      const { homedir } = await import('node:os');
      const root = join(homedir(), '.uuli-dev-all');
      try {
        const probe = JSON.parse(readFileSync(join(root, 'probe.json'), 'utf8'));
        if (
          resolve(process.cwd(), '../..') !== probe.source ||
          !/^[a-f0-9]{8}-[a-f0-9]{10}$/.test(probe.id) ||
          !probe.label?.endsWith(' · ' + probe.id.slice(-10)) ||
          !/^[a-f0-9]{16}$/.test(probe.nonce) ||
          !/^(Mac|Windows|Ubuntu|Fedora) · [a-f0-9]{10}$/.test(probe.label)
        )
          return new Response(null, { status: 404 });
        if (
          event.request.method === 'POST' &&
          event.request.headers.get('x-uuli-rendered') === probe.nonce
        ) {
          const layout = event.request.headers.get('x-uuli-layout') ?? '';
          writeFileSync(
            join(root, 'rendered.json'),
            JSON.stringify({
              ...probe,
              pid: process.pid,
              layout: /^rail -?\d+,-?\d+ at \d+$/.test(layout) ? layout : ''
            })
          );
          return new Response(null, { status: 204 });
        }
        return Response.json(
          {
            nonce: probe.nonce,
            label: probe.label,
            id: probe.id,
            sidebar: Math.abs(Date.now() - probe.sidebar) < 90000
          },
          { headers: { 'cache-control': 'no-store' } }
        );
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    if (denied?.status === 303 && event.url.pathname === '/sign-in') {
      restoreDevPage(event.url, denied);
      if (denied.headers.get('location') === '/') {
        const { resumePage } = await import('#lib/server/runtime.ts');
        const { activeChats } = await import('#lib/server/chats.ts');
        const { previewRows } = await import('#lib/server/live/dev-server.ts');
        denied.headers.set(
          'location',
          resumePage(
            Object.keys(activeChats()),
            previewRows().map((row) => row.chat)
          )
        );
      }
    }
    if (
      !denied &&
      event.url.pathname === '/api/health' &&
      event.request.method === 'POST' &&
      fromShell(event.request)
    ) {
      const mode = event.url.searchParams.get('window');
      if (mode !== 'detached' && mode !== 'attached' && mode !== 'replace')
        return new Response(null, { status: 400 });
      const { setDetached } = await import('#lib/server/runtime.ts');
      if (mode === 'replace') cancelWorkRequests();
      else setDetached(mode === 'detached');
      if (mode === 'attached') return new Response('busy');
      const { chatsRunning } = await import('#lib/server/chats.ts');
      const { previewsRunning } = await import('#lib/server/live/dev-server.ts');
      const { liveDecisionsPending } = await import('#lib/server/ai/permits.ts');
      const { queueIdle } = await import('#lib/server/workflows/runner.ts');
      const { revealBusy } = await import('#lib/server/pipeline.ts');
      const busy =
        revealBusy() ||
        chatsRunning() ||
        liveDecisionsPending() ||
        !queueIdle() ||
        previewsRunning() ||
        commandsRunning() ||
        updateGate.writes;
      if (mode === 'replace' && !busy) updateGate.restartingUntil = Date.now() + 5000;
      return new Response(busy ? 'busy' : 'idle', { headers: { 'cache-control': 'no-store' } });
    }
  }
  if (
    !denied &&
    event.url.pathname === '/api/remote' &&
    event.request.method === 'POST' &&
    fromShell(event.request)
  ) {
    const state = event.url.searchParams.get('power');
    if (state !== 'sleep' && state !== 'wake') return new Response(null, { status: 400 });
    record('desktop.runtime', { event: state });
    const { powerClock } = await import('#lib/server/live/power.ts');
    powerClock.event(state === 'sleep' ? 'system:will-sleep' : 'system:did-wake');
    (await import('#lib/server/remote/service.ts')).power(state);
    if (state === 'wake') {
      void import('#lib/server/hosts/ssh-transport.ts').then((m) => m.reconcileSSH());
      void import('#lib/server/live/dev-server.ts').then((m) => m.reconcilePreviews());
    }
    return new Response(null, { status: 204 });
  }
  // The shell authenticates with this launch's key, independent of the
  // WebView's pre-command cookie. Allow its runtime and updater polls only.
  const shellRuntime =
    ['/api/runtime', '/api/updates'].includes(event.url.pathname) && fromShell(event.request);
  const refused = denied ?? (shellRuntime ? null : whileCommandsRun(event));
  if (refused) {
    if (event.request.method === 'POST' && event.url.pathname.startsWith('/api/permits/'))
      record('request.ended', { status: refused.status, ms: 0 });
    return refused;
  }
  // A stall names the routes it held up (`timing.ts`), by route, never the address asked.
  const write = event.request.method !== 'GET' && event.url.pathname !== '/api/updates';
  if (write && Date.now() < updateGate.restartingUntil)
    return new Response('Restarting Uuli', { status: 503 });
  if (write) updateGate.writes++;
  const done = answering(event.route?.id ?? 'page');
  try {
    return await voiceTrace(event.request, async () => {
      const part = event.url.pathname.split('/')[event.url.pathname.startsWith('/api/') ? 2 : 1];
      const area =
        part === 'chats'
          ? 'chat'
          : part === 'pill' ||
              part === 'panel' ||
              part === 'run' ||
              part === 'models' ||
              part === 'settings' ||
              part === 'updates' ||
              part === 'mcp'
            ? part
            : 'other';
      const track = write && part !== 'diagnostics' && part !== 'page-error';
      const start = performance.now();
      if (track) record('request.started', { area });
      const response = await resolve(event);
      if (track || response.status >= 500)
        record(
          'request.ended',
          { ms: Math.round(performance.now() - start), status: response.status },
          response.status >= 500 ? 'error' : 'info'
        );
      return response;
    });
  } finally {
    if (write) updateGate.writes--;
    done();
  }
};
