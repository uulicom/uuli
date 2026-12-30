type Row = { id: string; dependsOn?: readonly string[]; observedLevel?: number };
type Portrait = { key: string; ids: string[]; x: number; page?: 'previous' | 'next' };
type Connection = { from: string; to: string; via?: number };

// The inspector keeps all named inputs, including ones already reachable
// along another branch. Untimed serial workflows use the previous step.
function upstream(row: Row, previous?: string) {
  return row.dependsOn ?? (previous && row.observedLevel === undefined ? [previous] : []);
}

export function handoffs<T extends Row>(rows: T[], step: T) {
  const before = new Set(upstream(step, rows[rows.indexOf(step) - 1]?.id));
  return {
    from: rows.filter((row) => row.id !== step.id && before.has(row.id)),
    to: rows.filter(
      (row, i) => row.id !== step.id && upstream(row, rows[i - 1]?.id).includes(step.id)
    )
  };
}

function dependencies(rows: readonly Row[]) {
  const inputs = new Map<string, string[]>();
  const observed = new Map<string, number>();
  let previous: string | undefined;
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !row.id.trim() || inputs.has(row.id)) continue;
    if (row.observedLevel !== undefined) observed.set(row.id, row.observedLevel);
    const parents = upstream(row, previous);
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
  const ancestors = new Map<string, Set<string>>();
  while (remaining.size) {
    const id =
      [...remaining].find((key) => inputs.get(key)!.every((p) => !remaining.has(p))) ??
      [...remaining][0];
    const parents = inputs.get(id)!.filter((p) => depth.has(p));
    // A brief and a breakdown of that same brief can both be inputs. Trace
    // their shared path once on the canvas. The inspector keeps every input
    // from the original row, including those reachable through another one.
    const upstream = new Set(parents.flatMap((p) => [...ancestors.get(p)!]));
    inputs.set(
      id,
      parents.filter((p) => !upstream.has(p))
    );
    for (const p of parents) upstream.add(p);
    ancestors.set(id, upstream);
    depth.set(id, Math.max(observed.get(id) ?? 0, ...parents.map((p) => depth.get(p)! + 1)));
    remaining.delete(id);
  }
  const levels: string[][] = [];
  for (const id of inputs.keys()) (levels[depth.get(id)!] ??= []).push(id);
  return { levels, depth, inputs, timed: observed.size > 0 };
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
  const { levels, depth, inputs, timed } = dependencies(rows);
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
    if (!timed) ids.sort((a, b) => positions.get(a)! - positions.get(b)!);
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
      node.x = 0.5 + (i - (layer.length - 1) / 2) / width;
    });
  }

  // Center a parent over its own children. Shared joins must not pull
  // separate branches together. Leave a full portrait slot between peers.
  for (let level = layers.length - 2; level >= 0; level--) {
    const layer = layers[level];
    if (layer.length === 1) continue;
    const branches = layer.map((node) =>
      children.get(node)!.filter((child) => parents.get(child)!.length === 1)
    );
    // A peer with no children still owns its place in this row. Pulling
    // its neighbour to the middle would push the whole row off centre.
    if (branches.some((branch) => !branch.length)) continue;
    for (const [i, node] of layer.entries()) {
      const own = branches[i];
      const left = i ? layer[i - 1].x + 1 / width : 0.5 / width;
      const right = 1 - (layer.length - i - 0.5) / width;
      node.x = Math.min(right, Math.max(left, mean(own)));
    }
  }

  const skips = (a: Portrait, b: Portrait) => depth.get(b.ids[0])! - depth.get(a.ids[0])! > 1;
  // Route genuine long links just outside the rows they pass, even if
  // another row elsewhere in the map has dozens of workers.
  const columns =
    width +
    ([...children].some(([from, targets]) => targets.some((to) => skips(from, to))) ? 0.5 : 0);
  for (const layer of layers) {
    for (const node of layer) node.x = 0.5 + ((node.x - 0.5) * width) / columns;
  }
  // All children receiving the same inputs share the same side of the
  // map. This also keeps a single line when a worker slot opens later.
  const lanes = new Map<string, number>();
  for (const [source, targets] of children) {
    const last = Math.max(...targets.map((t) => depth.get(t.ids[0])!));
    const first = depth.get(source.ids[0])! + 1;
    if (last <= first) continue;
    const key = JSON.stringify(targets.map((t) => t.key));
    if (lanes.has(key)) continue;
    const between = layers.slice(first, last);
    const left = Math.min(...between.map((row) => row[0].x)) - 0.65 / columns;
    const right = Math.max(...between.map((row) => row.at(-1)!.x)) + 0.65 / columns;
    lanes.set(key, source.x + mean(targets) <= left + right ? left : right);
  }
  const edges: Connection[] = [];
  for (const layer of layers) {
    for (const node of layer) {
      for (const parent of parents.get(node)!) {
        const edge: Connection = { from: parent.key, to: node.key };
        if (skips(parent, node)) {
          edge.via = lanes.get(JSON.stringify(children.get(parent)!.map((t) => t.key)));
        }
        edges.push(edge);
      }
    }
  }
  return { layers, edges, columns, foldable };
}
