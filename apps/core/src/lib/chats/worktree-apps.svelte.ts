import { platform } from '../platform.svelte.ts';
import { get } from '../api.ts';
import { toast } from '../ui/toast.svelte.ts';
import { preferredApp, type Launcher, type appChoices } from './worktree-apps.ts';

export const launchers: Launcher[] = ['terminal', 'editor'];
export const defaults = $state({ terminal: 'Terminal', editor: 'VS Code' });
export const choices = $state<{ apps?: ReturnType<typeof appChoices>; failed: boolean }>({
  failed: false
});
let pending: Promise<void> | undefined;
let checkedAt = 0;
let initial: Promise<void> | undefined;
export const preferences = $state({ ready: false });

function readDefaults(seed: Partial<Record<Launcher, string>> = {}) {
  let complete = true;
  for (const kind of launchers) {
    let saved = null;
    try {
      saved = localStorage.getItem('uuli-worktree-' + kind);
    } catch {
      // The initial choices still work when preferences cannot be saved.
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
  if (!choices.apps?.[kind].includes(name)) return;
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
