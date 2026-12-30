// Timers for unrelated background collection pause while Daily Dev has no window.
const state = globalThis as typeof globalThis & {
  uuliDetached?: boolean;
  uuliWindow?: AbortController;
  uuliDetachTimer?: NodeJS.Timeout;
};
export const windowLifetime = () => (state.uuliWindow ??= new AbortController()).signal;
export const detached = () => state.uuliDetached === true;
export function setDetached(value: boolean) {
  if (detached() === value) return;
  state.uuliDetached = value;
  // A brief Dev reconnect keeps the same foreground decisions. Repeated
  // presence polls must neither cancel them nor restart the grace period.
  if (value) {
    state.uuliDetachTimer = setTimeout(() => {
      (state.uuliWindow ??= new AbortController()).abort();
    }, 5 * 60_000);
    state.uuliDetachTimer.unref();
  } else {
    clearTimeout(state.uuliDetachTimer);
    if (state.uuliWindow?.signal.aborted) state.uuliWindow = undefined;
  }
}

// Prefer the one active conversation. With several, show the sidebar and all their alerts.
export function resumePage(active: string[], services: string[]) {
  const chats = new Set(active.length ? active : services);
  if (!chats.size) return '/';
  const [id] = chats;
  return chats.size === 1 && /^[a-zA-Z0-9_-]+$/.test(id) ? '/chats/' + id : '/home';
}
