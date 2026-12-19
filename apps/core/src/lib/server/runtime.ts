// Timers for unrelated background collection pause while Daily Dev has no window.
const state = globalThis as typeof globalThis & { uuliDetached?: boolean };
export const detached = () => state.uuliDetached === true;
export function setDetached(value: boolean) {
  state.uuliDetached = value;
}

// Prefer the one active conversation. With several, show the sidebar and all their alerts.
export function resumePage(active: string[], services: string[]) {
  const chats = new Set(active.length ? active : services);
  if (!chats.size) return '/';
  const [id] = chats;
  return chats.size === 1 && /^[a-zA-Z0-9_-]+$/.test(id) ? '/chats/' + id : '/home';
}
