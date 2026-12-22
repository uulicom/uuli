import { onMount, untrack } from 'svelte';
import { get, send } from '#lib/api.ts';
import { chats } from '#lib/chats/store.svelte.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import {
  initialDefaults,
  workPolicy,
  type AwakeStatus,
  type KeepAwakeDefaults,
  type Mode,
  type SleepOptions,
  type Unit
} from './awake.ts';

interface Shell {
  metadata: { currentWindow: { label: string } };
  invoke(command: string, args?: Record<string, unknown>): Promise<AwakeStatus>;
}
const path = '/api/keep-awake-defaults';
let shell: Shell | undefined;
let revision = 0;
export const awake = $state({
  status: null as AwakeStatus | null,
  defaults: { ...initialDefaults },
  loaded: false,
  busy: false,
  saving: false,
  idleUntil: null as number | null,
  now: Date.now()
});

function accept(next: AwakeStatus) {
  const previous = awake.status;
  if (previous?.active && !next.active && next.endedReason === 'battery') {
    toast(
      'Keep Mac awake ended because battery reached ' +
        (next.batteryPercent ?? previous.minBatteryPercent) +
        '%.'
    );
  }
  awake.status = next.supported ? next : null;
  awake.now = Date.now();
}

async function sync() {
  if (!shell || awake.busy) return;
  const request = ++revision;
  try {
    const result = await shell.invoke('awake_status');
    if (request === revision) accept(result);
  } catch {
    // A previous version of the desktop shell may be serving this page.
  }
}

async function command(name: string, args?: Record<string, unknown>) {
  if (!shell || awake.busy) return false;
  awake.busy = true;
  let failed = false;
  ++revision;
  try {
    accept(await shell.invoke(name, args));
    return true;
  } catch (err) {
    failed = true;
    toast(typeof err === 'string' ? err : 'Couldn’t update Keep Mac awake.');
    return false;
  } finally {
    awake.busy = false;
    if (failed) void sync();
  }
}

export async function saveDefaults(change: Partial<KeepAwakeDefaults>) {
  if (!awake.loaded || awake.saving) return;
  awake.saving = true;
  try {
    awake.defaults = await send<KeepAwakeDefaults>(path, 'POST', { ...awake.defaults, ...change });
  } catch {
    toast('Couldn’t save your session defaults. Try again.');
  } finally {
    awake.saving = false;
  }
}

export function start(mode: Mode, value?: number) {
  const { allowDisplaySleep, minBatteryPercent } = awake.defaults;
  return command('awake_start', {
    mode,
    options: { allowDisplaySleep, minBatteryPercent },
    durationSeconds: mode === 'timed' ? value : null,
    untilEpochMs: mode === 'until' ? value : null
  });
}
export function stop() {
  return command('awake_stop');
}
export function update(options: SleepOptions) {
  return command('awake_update', { options });
}
export async function extend(extendAmount: number, extendUnit: Unit) {
  if (await command('awake_extend', { seconds: extendAmount * (extendUnit === 'h' ? 3600 : 60) })) {
    if (extendAmount !== awake.defaults.extendAmount || extendUnit !== awake.defaults.extendUnit)
      await saveDefaults({ extendAmount, extendUnit });
  }
}

async function load() {
  await sync();
  if (!awake.status || awake.loaded) return;
  try {
    awake.defaults = await get<KeepAwakeDefaults>(path);
    awake.loaded = true;
  } catch {
    toast('Couldn’t load session defaults. Uuli will try again when you return.');
  }
}

// Owned by the app layout so moving between chats or opening Settings never
// resets the grace period or interrupts a countdown.
export function watchAwake() {
  const policy = workPolicy();
  let workflowRunning = $state(false);
  $effect(() => {
    if (!awake.loaded || !awake.defaults.autoWhileWorking) return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await get<boolean>('/api/agents?working');
        if (!stale) workflowRunning = value;
      } catch {
        if (!stale) workflowRunning = false;
      }
      if (!stale) timer = setTimeout(refresh, 10000);
    }
    void refresh();
    return () => {
      stale = true;
      clearTimeout(timer);
      workflowRunning = false;
    };
  });
  onMount(() => {
    const bridge = (window as Window & { __TAURI_INTERNALS__?: Shell }).__TAURI_INTERNALS__;
    if (bridge?.metadata.currentWindow.label !== 'main') return;
    shell = bridge;
    void load();
    window.addEventListener('focus', load);
    return () => {
      window.removeEventListener('focus', load);
      ++revision;
      shell = undefined;
    };
  });

  $effect(() => {
    if (!awake.status?.active) return;
    const end = awake.status.endsAtMs;
    const tick = setInterval(() => {
      awake.now = Date.now();
    }, 1000);
    const poll = setInterval(sync, 15_000);
    const expiry = end ? setTimeout(sync, Math.max(100, end - Date.now())) : undefined;
    return () => {
      clearInterval(tick);
      clearInterval(poll);
      clearTimeout(expiry);
    };
  });

  $effect(() => {
    if (!awake.status || awake.busy) return;
    const working =
      workflowRunning ||
      Object.keys(chats.active).length > 0 ||
      Object.values(chats.thinking).some(Boolean);
    const action = policy(
      awake.now,
      working,
      awake.loaded && awake.defaults.autoWhileWorking,
      awake.status.mode
    );
    awake.idleUntil = typeof action === 'number' ? action : null;
    if (action === 'start') untrack(() => void start('while-working'));
    if (action === 'stop') untrack(() => void stop());
  });
}
