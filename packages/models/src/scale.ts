// Which embedding model Uuli reads meaning with, and its scores on the English model's scale
// (2026-12-04, docs/decisions/2026-12-04_uuli-reads-every-language.md).
//
// Two models: bge-small-en-v1.5 (English only, the first) and multilingual-e5-small (about 100
// languages). Every threshold Uuli has (recall's RELEVANT, the topic merges, the meaning guards,
// the organizer's topic match) was measured on bge-small-en's scores. multilingual-e5-small scores
// the same pairs higher and closer together (most between 0.7 and 0.9), so its scores are put on
// the English model's scale before anything compares them: `onScale` for a score, `offScale` for a
// threshold that goes into a query. The map comes from both models reading the same invented texts
// (tools/multilingual/calibrate.mjs, `calibration.ts`). For bge-small-en both are the identity.
//
// No model is loaded here, so memory and topics can import it.
import { CALIBRATION } from './calibration.ts';
import { CALIBRATION_BASE } from './calibration-base.ts';

export type EmbedderName = 'bge-small-en' | 'multilingual-e5-small' | 'multilingual-e5-base';

export interface EmbedderSpec {
  name: EmbedderName;
  /** The model's folder under assets. */
  model: string;
  pooling: 'cls' | 'mean';
  /** Put before a search string. */
  query: string;
  /** Put before anything stored. */
  passage: string;
  /** How many numbers a vector has. Memory's columns are made this wide. */
  dims: number;
}

export const EMBEDDERS: Record<EmbedderName, EmbedderSpec> = {
  'bge-small-en': {
    name: 'bge-small-en',
    model: 'Xenova/bge-small-en-v1.5',
    pooling: 'cls',
    query: 'Represent this sentence for searching relevant passages: ',
    passage: '',
    dims: 384
  },
  'multilingual-e5-small': {
    name: 'multilingual-e5-small',
    model: 'Xenova/multilingual-e5-small',
    pooling: 'mean',
    query: 'query: ',
    passage: 'passage: ',
    dims: 384
  },
  // Measured against the small one (memory, speed, accuracy); 768 numbers, so a
  // database made with it has wider columns, and Uuli does not switch an existing one to it.
  'multilingual-e5-base': {
    name: 'multilingual-e5-base',
    model: 'Xenova/multilingual-e5-base',
    pooling: 'mean',
    query: 'query: ',
    passage: 'passage: ',
    dims: 768
  }
};

export const DEFAULT_EMBEDDER: EmbedderName = 'bge-small-en';

export const isEmbedderName = (x: unknown): x is EmbedderName =>
  typeof x === 'string' && x in EMBEDDERS;

let active: EmbedderName = isEmbedderName(process.env.UULI_EMBEDDER)
  ? process.env.UULI_EMBEDDER
  : DEFAULT_EMBEDDER;
const listeners: ((name: EmbedderName) => void)[] = [];

/** The model meaning is read with in this process. */
export function embedderName(): EmbedderName {
  return active;
}

export function embedderSpec(): EmbedderSpec {
  return EMBEDDERS[active];
}

/**
 * Reads meaning with `name` from here on in this process. `UULI_EMBEDDER` wins when set (the eval
 * and a test pin the model that way). Vectors already stored stay as they are: the caller reads
 * them again (`apps/core/src/lib/server/embedder.ts`).
 */
export function setEmbedder(name: EmbedderName): void {
  const pinned = process.env.UULI_EMBEDDER;
  const next = isEmbedderName(pinned) ? pinned : name;
  if (next === active) return;
  active = next;
  for (const f of listeners) f(next);
}

/** Called when the model changes, so a cache of vectors from the old one can go. */
export function onEmbedderChange(f: (name: EmbedderName) => void): void {
  listeners.push(f);
}

// [English score, multilingual score] knots, the passage map and the question map averaged: on
// the calibration texts they are within 0.012 of each other.
const knotsOf = (c: typeof CALIBRATION): [number, number][] =>
  c.same.map(([x, y], i) => [x, (y + c.query[i][1]) / 2] as [number, number]);
const KNOTS: Record<Exclude<EmbedderName, 'bge-small-en'>, [number, number][]> = {
  'multilingual-e5-small': knotsOf(CALIBRATION),
  'multilingual-e5-base': knotsOf(CALIBRATION_BASE)
};

function interpolate(v: number, from: 0 | 1, to: 0 | 1): number {
  const k = KNOTS[active as Exclude<EmbedderName, 'bge-small-en'>];
  if (v <= k[0][from]) {
    // Below the first knot: a straight line through it and the point (-1, -1).
    const [a, b] = [k[0][from], k[0][to]];
    return -1 + ((v + 1) * (b + 1)) / (a + 1);
  }
  for (let i = 1; i < k.length; i++)
    if (v <= k[i][from]) {
      const [x0, y0, x1, y1] = [k[i - 1][from], k[i - 1][to], k[i][from], k[i][to]];
      return y0 + ((v - x0) * (y1 - y0)) / (x1 - x0 || 1);
    }
  // Above the last knot: a straight line from it to (1, 1).
  const [a, b] = [k[k.length - 1][from], k[k.length - 1][to]];
  return b + ((v - a) * (1 - b)) / (1 - a || 1);
}

/** A cosine from the model in use, on the English model's scale. */
export function onScale(score: number): number {
  return active === 'bge-small-en' ? score : interpolate(score, 1, 0);
}

/** A threshold on the English model's scale, as the model in use scores it (for a query). */
export function offScale(threshold: number): number {
  return active === 'bge-small-en' ? threshold : interpolate(threshold, 0, 1);
}
