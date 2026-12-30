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

export const teamViews = ['Chat', 'Progress', 'Map', 'Diff'] as const;
export type TeamView = (typeof teamViews)[number];
export type RightTab = 'teams' | 'changes' | 'preview';
export type BottomTab = 'terminal' | 'servers' | 'checks';
export type RightSplit = 'none' | 'vertical' | 'horizontal';
export type ChatView = 'chat' | RightTab | BottomTab;
export type WorkbenchLayout = {
  version: 2;
  right: {
    open: boolean;
    tab: RightTab;
    secondary?: RightTab;
    secondaryTeam?: string;
    teamView?: TeamView;
    secondaryTeamView?: TeamView;
    secondaryFileWidth?: number;
    split: RightSplit;
    width: number;
    secondaryWidth?: number;
    splitRatio: number;
    expanded?: boolean;
    team?: string;
    fileWidth?: number;
    appWidth?: number;
  };
  bottom: {
    open: boolean;
    tab: BottomTab;
    height: number;
    expanded?: boolean;
  };
};

// Keep a strict allowlist. No terminal output, paths, commands or preview addresses
// belong in a layout. Old project preferences cannot select a chat's team.
export function readWorkbenchLayout(
  raw?: string | null,
  source: 'project' | 'chat' = 'chat'
): WorkbenchLayout {
  const layout: WorkbenchLayout = {
    version: 2,
    right: { open: false, tab: 'changes', split: 'none', width: 440, splitRatio: 0.52 },
    bottom: { open: false, tab: 'terminal', height: 240 }
  };
  if (!raw) return layout;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return layout;
  }
  if (!data || typeof data !== 'object') return layout;
  const r = layout.right,
    b = layout.bottom;
  const size = (n: number, fallback: number) =>
    Number.isFinite(n) && n > 0 && n <= 10000 ? n : fallback;
  const old = data.version !== 2;
  if (old) {
    const legacy = readDock(raw, source);
    if (legacy.open === 'terminal' || legacy.open === 'checks') {
      b.open = true;
      b.tab = legacy.open;
      if (legacy.expanded) b.expanded = true;
    } else if (legacy.open) {
      r.open = true;
      r.tab = legacy.open;
      if (legacy.expanded) r.expanded = true;
    }
  }
  const right = old ? data : (data.right ?? {});
  const bottom = old ? data : (data.bottom ?? {});
  if (!old) {
    if (
      ['changes', 'teams', 'preview'].includes(right.tab) &&
      (source === 'chat' || right.tab !== 'teams')
    ) {
      r.tab = right.tab;
      r.open = right.open === true;
    }
    if (['terminal', 'servers', 'checks'].includes(bottom.tab)) {
      b.tab = bottom.tab;
      b.open = bottom.open === true;
    }
    if (
      source === 'chat' &&
      r.open &&
      (['teams', 'changes', 'preview'].includes(right.secondary) ||
        (right.secondary === undefined && r.tab !== 'preview')) &&
      ['horizontal', 'vertical'].includes(right.split)
    ) {
      r.split = right.split;
      r.secondary = right.secondary ?? (r.tab === 'teams' ? 'changes' : 'teams');
    }
    if (source === 'chat' && r.open && right.expanded === true) r.expanded = true;
    if (source === 'chat' && b.open && bottom.expanded === true) b.expanded = true;
    if (Number.isFinite(right.splitRatio))
      r.splitRatio = Math.min(0.7, Math.max(0.3, right.splitRatio));
    if (
      source === 'chat' &&
      typeof right.secondaryTeam === 'string' &&
      right.secondaryTeam.length <= 128
    )
      r.secondaryTeam = right.secondaryTeam;
    if (source === 'chat') {
      if (teamViews.includes(right.teamView)) r.teamView = right.teamView;
      if (teamViews.includes(right.secondaryTeamView))
        r.secondaryTeamView = right.secondaryTeamView;
    }
    if (size(right.secondaryFileWidth, 0)) r.secondaryFileWidth = right.secondaryFileWidth;
    if (size(right.secondaryWidth, 0)) r.secondaryWidth = right.secondaryWidth;
  }
  if (
    source === 'chat' &&
    (!old || r.tab === 'teams') &&
    typeof right.team === 'string' &&
    right.team.length <= 128
  )
    r.team = right.team;
  r.width = Math.max(340, size(old ? right.teamWidth : 0, size(right.width, r.width)));
  if (size(right.fileWidth, 0)) r.fileWidth = right.fileWidth;
  if (size(right.appWidth, 0)) r.appWidth = right.appWidth;
  b.height = Math.max(180, size(bottom.height, b.height));
  return layout;
}

type Card = { id: string; view: ChatView; team?: string; teamView?: TeamView };
export type GridLayout = {
  preferred: number;
  focus: number;
  zoomed: boolean;
  slots: ((Card & { member?: Card }) | null)[];
};

// Apply the same allowlist to live tiles and stored preferences. Never serialize
// a Tile directly: it can contain draft text, local files and preview tickets.
export function gridLayout(value: unknown, available: ReadonlySet<string>): GridLayout | undefined {
  const data = value as GridLayout | null;
  if (!Array.isArray(data?.slots) || data.slots.length !== 6) return;
  function card(tile?: Card | null): Card | undefined {
    if (!tile || !available.has(tile.id)) return;
    const view = ['chat', 'teams', 'preview', 'changes', 'terminal', 'servers', 'checks'].includes(
      tile.view
    )
      ? tile.view
      : 'chat';
    const result: Card = { id: tile.id, view };
    if (typeof tile.team === 'string' && tile.team.length <= 128) result.team = tile.team;
    if (tile.teamView && teamViews.includes(tile.teamView)) result.teamView = tile.teamView;
    return result;
  }
  const slots = data.slots.map((tile) => {
    const parent = card(tile);
    if (!parent) return null;
    const member = card(tile?.member);
    return member && member.id !== parent.id ? { ...parent, member } : parent;
  });
  // An intentionally cleared grid is distinct from one with no surviving chats.
  const first = slots.findIndex(Boolean);
  if (first < 0 && data.slots.some((tile) => tile !== null)) return;
  return {
    preferred: [2, 3, 4, 6].includes(data.preferred) ? data.preferred : 6,
    focus: Number.isInteger(data.focus) && slots[data.focus] ? data.focus : Math.max(0, first),
    zoomed: first >= 0 && data.zoomed === true,
    slots
  };
}

export function gridSize(width: number, height: number, desired = 6) {
  const rows = height >= 782 && desired > 1 ? 2 : 1;
  const columns = Math.min(width >= 1304 ? 3 : width >= 816 ? 2 : 1, desired === 4 ? 2 : desired);
  return { columns, capacity: Math.min(desired, rows * columns) };
}

export function nextView(available: ChatView[], used: ChatView[]): ChatView {
  return available.find((view) => !used.includes(view)) ?? 'chat';
}
