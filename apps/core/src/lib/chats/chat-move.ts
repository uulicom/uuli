export const WORKER_MOVE =
  'Workers stay with their parent chat. Move the parent chat instead, or archive/delete workers here.';
export const ACTIVE_MOVE =
  'Finish or stop the active runs before moving this chat. Its workers will move with it.';

export function hasSeparateWorker(rows: { id: string; context?: string | null }[]) {
  const selected = new Set(rows.map((c) => c.id));
  return rows.some(
    (c) => c.context?.startsWith('handoff:') && !selected.has(c.context.slice('handoff:'.length))
  );
}

type SelectableChat = {
  id: string;
  context?: string | null;
  folder_id?: string | null;
  archived_at?: string | null;
};

/** Expand a click or range only through worker links in this view. */
export function familyIds(rows: SelectableChat[], roots: string[]) {
  return descendants(rows, roots, true);
}

// A parent can leave the tree while its workers still have active chat records.
export function archivedFamilies(rows: SelectableChat[]) {
  return descendants(
    rows,
    rows.filter((row) => row.archived_at).map((row) => row.id),
    false
  );
}

function descendants(rows: SelectableChat[], roots: string[], sameArchive: boolean) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.context?.startsWith('handoff:')) continue;
    const parent = byId.get(row.context.slice('handoff:'.length));
    if (
      !parent ||
      (parent.folder_id ?? null) !== (row.folder_id ?? null) ||
      (sameArchive && !!parent.archived_at !== !!row.archived_at)
    )
      continue;
    const group = children.get(parent.id) ?? [];
    group.push(row.id);
    children.set(parent.id, group);
  }
  // Set iteration visits newly added descendants once, even with malformed cycles.
  const family = new Set(roots);
  for (const id of family) for (const child of children.get(id) ?? []) family.add(child);
  return family;
}
