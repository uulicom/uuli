type Row = { id: string; dependsOn?: readonly string[] };
type Portrait = { key: string; ids: string[]; x: number; page?: 'previous' | 'next' };
type Connection = { from: string; to: string; via?: number };

function dependencies(rows: readonly Row[]) {
  const inputs = new Map<string, string[]>();
  let previous: string | undefined;
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !row.id.trim() || inputs.has(row.id)) continue;
    const parents = Array.isArray(row.dependsOn) ? row.dependsOn : previous ? [previous] : [];
    inputs.set(
      row.id,
      [...new Set<string>(parents)].filter((id) => id !== row.id)
    );
    previous = row.id;
  }

  // Rows can arrive out of order. If a cycle has no ready node, show the
  // earliest remaining step and omit just its unresolved links.
  const remaining = new Set(inputs.keys());
  const depth = new Map<string, number>();
  while (remaining.size) {
    const id =
      [...remaining].find((key) => inputs.get(key)!.every((p) => !remaining.has(p))) ??
      [...remaining][0];
    const parents = inputs.get(id)!.filter((p) => depth.has(p));
    inputs.set(id, parents);
    depth.set(id, Math.max(0, ...parents.map((p) => depth.get(p)! + 1)));
    remaining.delete(id);
  }
  const levels: string[][] = [];
  for (const id of inputs.keys()) (levels[depth.get(id)!] ??= []).push(id);
  return { levels, depth, inputs };
}

// A wide split gets a page of portraits between two groups of offscreen
// steps. Keep those groups in the graph so every input still has a link.
function portraits(
  ids: string[],
  collapsed: boolean,
  capacity: number,
  recent: string[]
): Portrait[] {
  if (collapsed && ids.length >= 3) return [{ key: 'group:' + ids[0], ids, x: 0.5 }];
  const size = Math.max(2, capacity - 2);
  const anchor = recent.find((id) => ids.includes(id));
  const paged = ids.length > capacity;
  const start = paged && anchor ? Math.floor(ids.indexOf(anchor) / size) * size : 0;
  const end = paged ? start + size : ids.length;
  const visible: Portrait[] = ids
    .slice(start, end)
    .map((id) => ({ key: 'step:' + id, ids: [id], x: 0.5 }));
  if (start)
    visible.unshift({
      key: 'previous:' + ids[0],
      ids: ids.slice(0, start),
      x: 0.5,
      page: 'previous'
    });
  if (end < ids.length)
    visible.push({ key: 'next:' + ids[0], ids: ids.slice(end), x: 0.5, page: 'next' });
  return visible;
}

export function teamMap(
  rows: readonly Row[],
  collapsed: boolean,
  capacity = Infinity,
  recent: string[] = []
) {
  const { levels, depth, inputs } = dependencies(rows);
  const foldable = levels.some((level) => level.length >= 3);
  // Order branches before folding them. Paging an earlier split should never
  // move workers between pages in a later one.
  const positions = new Map<string, number>();
  for (const ids of levels) {
    for (const id of ids) {
      const parents = inputs.get(id)!;
      positions.set(
        id,
        parents.length
          ? parents.reduce((sum, p) => sum + positions.get(p)!, 0) / parents.length
          : 0.5
      );
    }
    ids.sort((a, b) => positions.get(a)! - positions.get(b)!);
    ids.forEach((id, i) => positions.set(id, (i + 0.5) / ids.length));
  }
  const layers = levels.map((ids) => portraits(ids, collapsed, capacity, recent));
  const width = Math.max(1, ...layers.map((layer) => layer.length));
  const byId = new Map<string, Portrait>();
  const children = new Map<Portrait, Portrait[]>();
  const parents = new Map<Portrait, Portrait[]>();
  const mean = (nodes: Portrait[]) => nodes.reduce((sum, n) => sum + n.x, 0) / nodes.length;

  for (const layer of layers) {
    for (const node of layer) {
      const sources = [
        ...new Set(node.ids.flatMap((id) => inputs.get(id)!.map((p) => byId.get(p)!)))
      ];
      parents.set(node, sources);
      children.set(node, []);
      for (const from of sources) children.get(from)!.push(node);
      for (const id of node.ids) byId.set(id, node);
    }
    layer.forEach((node, i) => {
      node.x = (i + 0.5) / layer.length;
    });
  }

  // Center a parent over its own children. Shared joins must not pull
  // separate branches together. Leave a full portrait slot between peers.
  for (let level = layers.length - 2; level >= 0; level--) {
    const layer = layers[level];
    if (layer.length === 1) continue;
    for (const [i, node] of layer.entries()) {
      const own = children.get(node)!.filter((child) => parents.get(child)!.length === 1);
      const left = i ? layer[i - 1].x + 1 / width : 0.5 / width;
      const right = 1 - (layer.length - i - 0.5) / width;
      node.x = Math.min(right, Math.max(left, own.length ? mean(own) : node.x));
    }
  }

  const skips = (a: Portrait, b: Portrait) => depth.get(b.ids[0])! - depth.get(a.ids[0])! > 1;
  const gutter = [...children].some(([from, targets]) => targets.some((to) => skips(from, to)))
    ? 1
    : 0;
  const columns = width + 2 * gutter;
  const edges: Connection[] = [];
  for (const layer of layers) {
    for (const node of layer) {
      node.x = (gutter + node.x * width) / columns;
      for (const parent of parents.get(node)!) {
        const edge: Connection = { from: parent.key, to: node.key };
        if (skips(parent, node))
          edge.via = parent.x + node.x <= 1 ? 0.5 / columns : 1 - 0.5 / columns;
        edges.push(edge);
      }
    }
  }
  return { layers, edges, columns, foldable };
}
