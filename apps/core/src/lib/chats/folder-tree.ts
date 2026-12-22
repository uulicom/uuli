import type { ChatFolder } from './folders.svelte.ts';

// Use the same order for the sidebar, range selection and both Move menus.
export function folderTree(folders: ChatFolder[]) {
  const children = new Map<string | null, ChatFolder[]>();
  for (const f of folders) {
    const group = children.get(f.parent_id) ?? [];
    group.push(f);
    children.set(f.parent_id, group);
  }
  type Entry = { f: ChatFolder; ancestors: string[]; path: string };
  const tree: Entry[] = [];
  const seen = new Set<string>();
  function visit(start: ChatFolder) {
    const stack: Entry[] = [{ f: start, ancestors: [], path: start.name }];
    while (stack.length) {
      const entry = stack.pop()!;
      const id = entry.f.id;
      if (seen.has(id)) continue;
      seen.add(id);
      tree.push(entry);
      const group = children.get(id);
      if (!group) continue;
      for (let i = group.length - 1; i >= 0; i--) {
        const f = group[i];
        stack.push({ f, ancestors: [...entry.ancestors, id], path: entry.path + ' / ' + f.name });
      }
    }
  }
  for (const f of children.get(null) ?? []) visit(f);
  // Partial lists should never hide chats.
  for (const f of folders) if (!seen.has(f.id)) visit(f);
  return tree;
}

// A move can target one level at a time, or search every eligible folder by name.
export function folderChoices(
  tree: ReturnType<typeof folderTree>,
  moving: string | undefined,
  level: string | undefined,
  query: string
) {
  const eligible = moving
    ? tree.filter(({ f, ancestors }) => f.id !== moving && !ancestors.includes(moving))
    : tree;
  const byId = new Map(eligible.map((entry) => [entry.f.id, entry]));
  const parent = byId.get(level ?? '');
  const branches = new Set(eligible.map(({ ancestors }) => ancestors.at(-1)));
  const filter = query.trim().toLowerCase();
  const rows = eligible
    .filter(({ f, ancestors }) =>
      filter ? f.name.toLowerCase().includes(filter) : ancestors.at(-1) === parent?.f.id
    )
    .map(({ f, ancestors }) => ({
      folder: f,
      breadcrumb: filter ? byId.get(ancestors.at(-1) ?? '')?.path : undefined,
      drill: !filter && branches.has(f.id)
    }));
  return { parent, rows, filter };
}
