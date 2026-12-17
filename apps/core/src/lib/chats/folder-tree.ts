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
