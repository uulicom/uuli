export type Tool = 'terminal' | 'changes' | 'preview' | 'checks';
export type Dock = {
  side: 'right' | 'bottom';
  width: number;
  height: number;
  fileWidth?: number;
  appWidth?: number;
  open: Tool | 'teams' | '';
  expanded?: true;
  team?: string;
};
// Keep the composer reachable even at 125% / 150% scaling. Below these
// minima the workbench uses a full tab that can always return to chat.
export const splitHeight = 560;
export function dimension(value: number, total: number, right: boolean) {
  const minimum = right ? 320 : 224;
  const maximum = total - (right ? 374 : 336);
  return Math.min(Math.max(minimum, value), Math.max(0, maximum));
}
export function readDock(raw?: string | null, source: 'project' | 'chat' = 'project'): Dock {
  const defaults: Dock = { side: 'right', width: 468, height: 352, open: '' };
  try {
    const data = JSON.parse(raw ?? 'null');
    if (!data || typeof data !== 'object') return defaults;
    const size = (n: number, fallback: number) =>
      Number.isFinite(n) && n > 0 && n <= 10000 ? n : fallback;
    // A legacy project preference cannot select a team from another chat.
    const teams = source === 'chat' && data.open === 'teams';
    return {
      side: data.side === 'bottom' ? 'bottom' : defaults.side,
      width: size(data.teamWidth, size(data.width, defaults.width)),
      height: size(data.height, defaults.height),
      ...(size(data.fileWidth, 0) ? { fileWidth: data.fileWidth } : {}),
      ...(size(data.appWidth, 0) ? { appWidth: data.appWidth } : {}),
      ...(teams && typeof data.team === 'string' && data.team.length <= 128
        ? { team: data.team }
        : {}),
      ...(source === 'chat' && !teams && data.expanded === true ? { expanded: true } : {}),
      open:
        teams || ['terminal', 'changes', 'preview', 'checks'].includes(data.open) ? data.open : ''
    };
  } catch {
    return defaults;
  }
}

// Keep both composers usable when Teams is beside the parent.
export function teamPane(width: number, preferred = 468) {
  const size = dimension(Math.max(340, preferred), width, true);
  return { size, full: size < 340 };
}

export const minFiles = 176;
export function filePane(preferred: number | undefined, width: number, viewport: number) {
  // Keep room for the diff without overwriting the preference when the dock shrinks.
  const limit = Math.max(minFiles, Math.min(640, width - 384));
  const automatic = Math.max(224, Math.min(320, viewport * 0.23));
  return { limit, size: Math.round(Math.min(limit, Math.max(minFiles, preferred ?? automatic))) };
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
