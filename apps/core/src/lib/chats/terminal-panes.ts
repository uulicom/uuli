import type { TerminalTab } from './terminal-client.ts';

export type Pane = { key: number; ids: string[]; selected: string };

// Reconcile a fresh native listing by PTY identity. A tab belongs to exactly
// one strip, even when another window created it while the drawer was hidden.
export function reconcilePanes(previous: Pane[], tabs: TerminalTab[], active: string) {
  const fresh = new Set(tabs.map((t) => t.ptyId));
  const panes: Pane[] = [];
  for (const pane of previous) {
    const ids = pane.ids.filter((id) => fresh.delete(id));
    if (!ids.length) continue;
    const index = pane.ids.indexOf(pane.selected);
    const selected = ids.includes(pane.selected)
      ? pane.selected
      : ids[Math.min(Math.max(index, 0), ids.length - 1)];
    panes.push({ key: pane.key, ids, selected });
  }
  if (fresh.size) {
    if (!panes.length) panes.push({ key: 0, ids: [], selected: tabs.at(-1)!.ptyId });
    panes[0].ids.push(...fresh);
  }
  const prior = previous.find((p) => p.selected === active);
  const current = panes.find((p) => p.key === prior?.key) ?? panes[0];
  return { panes, active: current?.selected ?? '' };
}
