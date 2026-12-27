export const controls = ['Model', 'Reasoning', 'Mode'] as const;
export type Control = (typeof controls)[number];
export type Layout = { advanced: boolean; pinned: Control[] };
export const layoutKey = 'uuli.composer.controls.v1';

// Only layout is persisted. Profile, model, effort and grants stay with their existing scopes.
export function readLayout(raw: string | null): Layout {
  try {
    const stored = JSON.parse(raw || 'null');
    return {
      advanced: stored?.advanced === true,
      pinned: controls.filter((k) => Array.isArray(stored?.pinned) && stored.pinned.includes(k))
    };
  } catch {
    return { advanced: false, pinned: [] };
  }
}
export function showControl(
  name: Control,
  layout: Layout,
  editing: boolean,
  override?: { model?: string; effort?: string },
  mode?: string
) {
  if (editing || layout.advanced || layout.pinned.includes(name)) return true;
  if (name === 'Mode') return !!mode && mode !== 'ask';
  if (name === 'Model') return !!override?.model;
  return !!override?.effort;
}
