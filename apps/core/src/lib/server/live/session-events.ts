// Keep listeners across Dev module reloads. No folder paths or user content in events.
const state = globalThis as typeof globalThis & { uuliSessionListeners?: Set<() => void> };
const listeners = (state.uuliSessionListeners ??= new Set());
export function onSessionChange(check: () => void) {
  listeners.add(check);
  return () => {
    listeners.delete(check);
  };
}
export function sessionChanged() {
  // Let a grant update finish updating the active turn's snapshot first.
  queueMicrotask(() => {
    for (const check of listeners) check();
  });
}
