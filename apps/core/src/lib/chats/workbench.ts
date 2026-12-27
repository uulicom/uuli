export type Tool = 'terminal' | 'changes' | 'preview' | 'checks';
export type Dock = { side: 'right' | 'bottom'; width: number; height: number; open: Tool | '' };
// Keep the composer reachable even at 125% / 150% scaling. Below these
// minima the workbench uses a full tab that can always return to chat.
export const splitHeight = 560;
export function dimension(value: number, total: number, right: boolean) {
  const minimum = right ? 320 : 224;
  const maximum = total - (right ? 374 : 336);
  return Math.min(Math.max(minimum, value), Math.max(0, maximum));
}
export function readDock(raw?: string | null): Dock {
  const defaults: Dock = { side: 'bottom', width: 454, height: 240, open: '' };
  try {
    const data = JSON.parse(raw ?? 'null');
    if (!data || typeof data !== 'object') return defaults;
    const size = (n: number, fallback: number) =>
      Number.isFinite(n) && n > 0 && n <= 10000 ? n : fallback;
    return {
      side: data.side === 'right' ? 'right' : 'bottom',
      width: size(data.width, defaults.width),
      height: size(data.height, defaults.height),
      open: ['terminal', 'changes', 'preview', 'checks'].includes(data.open) ? data.open : ''
    };
  } catch {
    return defaults;
  }
}

export function dockKey(event: KeyboardEvent, mac: boolean): Tool | undefined {
  if (
    event.isComposing ||
    event.defaultPrevented ||
    event.altKey ||
    (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)
  )
    return;
  if (!event.shiftKey) return event.code === 'KeyJ' ? 'terminal' : undefined;
  if (event.code === 'KeyD') return 'changes';
  if (event.code === 'KeyP') return 'preview';
}
