import { platform } from '../platform.svelte.ts';

export type Appearance = 'system' | 'light' | 'dark';
const key = 'uuli.appearance';

function choice(value: string | null): Appearance {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export const appearance = $state({
  choice: choice(
    typeof document === 'undefined' ? null : (document.documentElement.dataset.appearance ?? null)
  )
});

function apply() {
  const root = document.documentElement;
  const value = appearance.choice;
  const dark =
    value === 'dark' || (value === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.appearance = value;
  if (root.classList.contains('dark') !== dark) {
    root.classList.toggle('dark', dark);
    window.dispatchEvent(new Event('uuli-appearance'));
  }
}

export function chooseAppearance(value: Appearance) {
  appearance.choice = value;
  apply();
  try {
    localStorage.setItem(key, value);
  } catch {
    // The current window still works with storage disabled.
  }
  syncShell();
}

function syncShell() {
  const shell = (
    window as Window & {
      __TAURI_INTERNALS__?: {
        metadata: { currentWindow: { label: string } };
        invoke(command: string, args: { choice: Appearance }): Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__;
  if (shell?.metadata.currentWindow.label === 'main') {
    void shell.invoke('set_appearance', { choice: appearance.choice }).catch(() => {});
  }
}

export function watchAppearance() {
  const system = matchMedia('(prefers-color-scheme: dark)');
  function sync(event: StorageEvent) {
    if (event.key !== key && event.key !== null) return;
    appearance.choice = choice(event.newValue);
    apply();
  }
  apply();
  // Windows draws its own title bar. Restore the choice from this profile on each launch.
  if (platform.os === 'win32') syncShell();
  system.addEventListener('change', apply);
  window.addEventListener('storage', sync);
  return () => {
    system.removeEventListener('change', apply);
    window.removeEventListener('storage', sync);
  };
}
