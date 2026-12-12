import type { MemoryEdge, MemoryNode } from '@uuli/contract';

/** The graph the page hands the map: what `/api/graph` returns. */
export interface MemoryGraph {
  /**
   * `times` on an item that stands for several of one name and source (a weekly meeting). A file
   * carries `where`, the folder it is in now; a folder, a file type or a month of files is
   * `summary`, a count rather than a thing seen.
   */
  nodes: (MemoryNode & {
    times?: number;
    where?: string;
    summary?: true;
    /** On a corrected node, the user's claims whose words it shows (`nodes-now.ts`). */
    toldBy?: string[];
  })[];
  edges: MemoryEdge[];
  /**
   * Every thing the map can draw, over the whole memory; `nodes` stops at the strongest few
   * hundred items, so a count of `nodes` is never the number of things.
   */
  kept: number;
  /** `kept` by bucket slug. A bucket with nothing in it has no key. */
  perBucket: Partial<Record<string, number>>;
}

/** A node as `/api/graph?around=` returns it: with its one sentence and its numbers. */
export interface DetailNode extends MemoryNode {
  text?: string | null;
  facts?: Record<string, string | number | boolean | null> | null;
  /** An item seen more than once under its name: how many times, the first and the last. */
  times?: number;
  first?: string;
  last?: string;
}

export interface Neighbourhood {
  relatedNotes?: string[];
  nodes: DetailNode[];
  edges: MemoryEdge[];
}

/** Reads one node's neighbourhood. The default asks this Mac's own endpoint. */
export type AroundLookup = (id: string, depth: number) => Promise<Neighbourhood>;

export const KIND_ITEM = 0;
export const KIND_ENTITY = 1;
export const KIND_BUCKET = 2;
export const KIND_OBSERVATION = 3;
export const KIND_TOPIC = 4;
