// A thing seen again and again under one name from one source (a weekly standup, a daily
// shift) is one entry on Memory, with how many times it came up, never one entry per time.
// Pure, so `/api/graph` and a test share it.
import type { BucketSlug, MemoryEdge, MemoryNode } from '@uuli/contract';

/** A node as Memory shows it: `times` when it stands for several items of one name. */
export type Counted<N> = N & { times?: number };

// Two files of one name in two folders are two files: a file's folder is part of its name here.
const keyOf = (n: Pick<MemoryNode, 'type' | 'source' | 'label'> & { where?: string }) =>
  n.type === 'item'
    ? `${n.source ?? ''}:${n.label.trim().toLowerCase()}${n.where ? `\u0000${n.where}` : ''}`
    : null;

/**
 * Items of one source and one name made one: the heaviest stands for them, in the area most of
 * them are in, with `times`. Edges move to the one kept, and their copies go.
 */
export function oneEach<
  N extends Pick<MemoryNode, 'id' | 'type' | 'source' | 'label' | 'weight'> & { where?: string }
>(
  nodes: (N & { bucket?: BucketSlug })[],
  edges: MemoryEdge[]
): { nodes: Counted<N & { bucket?: BucketSlug }>[]; edges: MemoryEdge[] } {
  const groups = new Map<string, (N & { bucket?: BucketSlug })[]>();
  for (const n of nodes) {
    const k = keyOf(n);
    if (k) groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  const to = new Map<string, string>();
  const kept = new Map<string, Counted<N & { bucket?: BucketSlug }>>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const top = group.reduce((a, b) => (b.weight > a.weight ? b : a));
    const votes = new Map<BucketSlug, number>();
    for (const n of group) if (n.bucket) votes.set(n.bucket, (votes.get(n.bucket) ?? 0) + 1);
    let bucket = top.bucket;
    for (const [b, v] of votes) if (v > (bucket ? (votes.get(bucket) ?? 0) : 0)) bucket = b;
    kept.set(top.id, { ...top, bucket, times: group.length });
    for (const n of group) if (n.id !== top.id) to.set(n.id, top.id);
  }
  if (!to.size) return { nodes, edges };
  const at = (id: string) => to.get(id) ?? id;
  // A kept item sits in its one area: its copies' links to other areas go.
  const areaId = new Map(
    nodes.flatMap((n) => (n.type === 'bucket' && n.bucket ? [[n.bucket, n.id]] : []))
  );
  const elsewhere = (e: MemoryEdge) => {
    const k = kept.get(e.from);
    const home = k?.bucket ? areaId.get(k.bucket) : undefined;
    return e.kind === 'in-bucket' && home !== undefined && e.to !== home;
  };
  const seen = new Map<string, MemoryEdge>();
  for (const e of edges) {
    const moved = { ...e, from: at(e.from), to: at(e.to) };
    if (moved.from === moved.to || elsewhere(moved)) continue;
    const k = `${moved.from}\u0000${moved.to}\u0000${moved.kind}`;
    const had = seen.get(k);
    if (!had || moved.weight > had.weight) seen.set(k, moved);
  }
  return {
    nodes: nodes.filter((n) => !to.has(n.id)).map((n) => kept.get(n.id) ?? n),
    edges: [...seen.values()]
  };
}
