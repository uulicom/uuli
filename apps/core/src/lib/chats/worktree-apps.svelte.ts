import { platform } from '../platform.svelte.ts';
import { get } from '../api.ts';
import { toast } from '../ui/toast.svelte.ts';
import { builtInTerminal, preferredApp, type Launcher, type appChoices } from './worktree-apps.ts';

export const launchers: Launcher[] = ['terminal', 'editor'];
export const defaults = $state({ terminal: builtInTerminal, editor: 'VS Code' });
export const choices = $state<{ apps?: ReturnType<typeof appChoices>; failed: boolean }>({
  failed: false
});
let pending: Promise<void> | undefined;
let checkedAt = 0;
let initial: Promise<void> | undefined;
export const preferences = $state({ ready: false });

export function launcherOptions(kind: Launcher) {
  const list = choices.apps?.[kind] ?? [];
  return kind === 'terminal' ? [builtInTerminal, ...list] : list;
}

function readDefaults(seed: Partial<Record<Launcher, string>> = {}) {
  let complete = true;
  for (const kind of launchers) {
    let saved = null;
    try {
      saved = localStorage.getItem('uuli-worktree-' + kind);
    } catch {
      // The initial choices still work when preferences cannot be saved.
    }
    // Only an explicit choice can send a terminal request outside Uuli.
    if (kind === 'terminal') {
      defaults.terminal =
        platform.os === 'darwin'
          ? preferredApp(kind, saved)
          : saved && launcherOptions(kind).includes(saved)
            ? saved
            : builtInTerminal;
      continue;
    }
    if (!saved) complete = false;
    if (platform.os !== 'darwin') {
      const list = choices.apps?.[kind] ?? [];
      defaults[kind] = saved && list.includes(saved) ? saved : (list[0] ?? '');
      continue;
    }
    defaults[kind] = preferredApp(kind, saved ?? seed[kind] ?? null);
  }
  return complete;
}

export function loadDefaults() {
  if (preferences.ready || initial) return;
  if (readDefaults()) {
    preferences.ready = true;
    return;
  }
  // Read only the frozen onboarding choices. Recheck saved preferences in
  // case the user chose an app while this request was in flight.
  initial = get<Partial<Record<Launcher, string>>>('/api/platform/worktree-apps/defaults')
    .then((seed) => {
      readDefaults(seed);
    })
    .catch(() => {
      /* Keep the regular defaults if the local read failed. */
    })
    .finally(() => {
      preferences.ready = true;
    });
}

export function setDefault(kind: Launcher, name: string) {
  if (!launcherOptions(kind).includes(name)) return;
  try {
    localStorage.setItem('uuli-worktree-' + kind, name);
    defaults[kind] = name;
  } catch {
    toast('Couldn’t save the default app.');
  }
}

// Discover on demand. Do not delay chat startup or send the app inventory to the page.
export function discoverApps() {
  if (pending || Date.now() - checkedAt < 30000) return;
  choices.failed = false;
  pending = get<ReturnType<typeof appChoices>>('/api/platform/worktree-apps')
    .then((list) => {
      choices.apps = list;
      if (platform.os !== 'darwin') readDefaults();
      checkedAt = Date.now();
    })
    .catch(() => {
      choices.failed = true;
    })
    .finally(() => {
      pending = undefined;
    });
}
