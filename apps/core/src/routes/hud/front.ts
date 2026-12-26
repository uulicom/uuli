// A reference to the window before the HUD takes focus. No pixels until Ask.
export type Front = 'off' | 'unavailable' | 'omit' | { key: string; app?: string; screen?: true };
type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

// A missing picture must never implicitly turn Enter into a text-only send.
export function needsWindowChoice(front: Front, attached: boolean) {
  return !attached && (front === 'off' || front === 'unavailable');
}

async function allowed() {
  const r = await fetch('/api/pill', { cache: 'no-store' });
  if (!r.ok) throw Error();
  return (await r.json()).on === true;
}

export async function pinFront(invoke: Invoke, current: () => boolean): Promise<Front> {
  try {
    if (!(await allowed())) return 'off';
    if (!current()) return 'unavailable';
    const key = await invoke('hud_action', { action: 'front' });
    if (typeof key === 'string' && key)
      return key.startsWith('screen:') ? { key, screen: true } : { key };
  } catch {
    // Never choose a different window behind an inaccessible one.
  }
  return 'unavailable';
}

export async function pinSelected(invoke: Invoke, choice: { key: string; app: string }) {
  const key = await invoke('hud_action', { action: 'pin-window', target: choice.key });
  if (typeof key !== 'string' || !key) throw Error();
  return { key, app: choice.app };
}

export async function includeFront(invoke: Invoke, key: string, current: () => boolean) {
  if (!(await allowed()) || !current()) throw Error();
  const group = await invoke('hud_action', { action: 'include-front', target: key });
  if (!Array.isArray(group) || group.length !== 1 || !group[0]?.picture?.rgba || !group[0].key)
    throw Error();
  return group;
}

export function replayHint(ink: string) {
  if (ink === 'updating' || ink === 'restart')
    return 'Marks unavailable. Save your work, then log out and back in to load Window Ink.';
  if (ink === 'repair')
    return 'Marks unavailable. Repair Window Ink in Settings → Voice & desktop.';
  return 'Couldn’t place marks. Reopen Ask Uuli over the same window and keep it in place.';
}
