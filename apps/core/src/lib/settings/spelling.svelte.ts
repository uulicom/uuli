import { platform } from '../platform.svelte.ts';
import { toast } from '../ui/toast.svelte.ts';

const key = 'uuli.spelling';
function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    return { check: saved?.check !== false, correct: saved?.correct === true };
  } catch {
    return { check: true, correct: false };
  }
}
export const spelling = $state(read());

export function messageSpelling() {
  return platform.os === 'darwin'
    ? {
        spellcheck: spelling.check,
        autocorrect: spelling.correct ? ('on' as const) : ('off' as const)
      }
    : {};
}

function syncMenu() {
  const shell = (
    window as Window & {
      __TAURI_INTERNALS__?: {
        metadata: { currentWindow: { label: string } };
        invoke(command: string, args: typeof spelling): Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__;
  if (shell?.metadata.currentWindow.label === 'main') {
    void shell.invoke('sync_spelling', { ...spelling }).catch(() => {});
  }
}

export function setSpelling(field: keyof typeof spelling, value: boolean) {
  spelling[field] = value;
  try {
    localStorage.setItem(key, JSON.stringify(spelling));
  } catch {
    toast('Spelling preferences changed for this window only.');
  }
  syncMenu();
}

export function watchSpelling() {
  if (platform.os !== 'darwin') return;
  function refresh() {
    Object.assign(spelling, read());
    syncMenu();
  }
  function storage(event: StorageEvent) {
    if (event.key === key || event.key === null) refresh();
  }
  function toggle(event: Event) {
    const field: unknown = (event as CustomEvent).detail;
    if (field === 'check' || field === 'correct') setSpelling(field, !spelling[field]);
  }
  window.addEventListener('storage', storage);
  window.addEventListener('uuli-spelling', toggle);
  refresh();
  return () => {
    window.removeEventListener('storage', storage);
    window.removeEventListener('uuli-spelling', toggle);
  };
}
