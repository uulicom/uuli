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

export function loadDefaults() {
  for (const kind of launchers) {
    try {
      defaults[kind] = preferredApp(kind, localStorage.getItem('uuli-worktree-' + kind));
    } catch {
      defaults[kind] = preferredApp(kind, null);
    }
  }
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
      checkedAt = Date.now();
    })
    .catch(() => {
      choices.failed = true;
    })
    .finally(() => {
      pending = undefined;
    });
}
