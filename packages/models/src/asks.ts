// The ask reader (docs/decisions/2026-12-09_uuli-reads-asks-on-the-mac-in-any-language.md): a light
// head on the vectors the embedding model in use already makes, one yes-or-no per kind. It reads
// whether a chat line asks its reader to do something, promises something, moves a plan or calls
// one off, in any language the model knows. Made by tools/asks/ on invented lines; the shared
// model is not touched.
//
// One head per embedding model, in assets/uuli/asks/asks-<embedder>.json. With no head for the
// model in use, `askHead` is null and the caller keeps its own patterns. Nothing is downloaded.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EmbedderName } from './scale.ts';

export const ASKS_DIR = 'uuli/asks';
export const ASK_KINDS = ['ask', 'promise', 'moved', 'called_off'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

/** A head as tools/asks/train.py writes it: logistic regression, or one hidden layer (ReLU). */
export interface AskHead {
  version: number;
  embedder: EmbedderName;
  kinds: AskKind[];
  thresholds: Record<AskKind, number>;
  type: 'logistic' | 'mlp';
  /** One row per kind (logistic), or per kind over the hidden layer (mlp). */
  weights: number[][];
  bias: number[];
  hidden?: { weights: number[][]; bias: number[] };
}

/** What the reader found in one line: each kind's score (0 to 1) and the kinds over threshold. */
export interface AskRead {
  scores: Record<AskKind, number>;
  kinds: AskKind[];
}

const dot = (w: number[], v: number[]) => {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * v[i];
  return s;
};

/** The head's read of one vector. Pure: tools and tests call it with a head and a vector. */
export function scoreAsk(head: AskHead, vector: number[]): AskRead {
  const x = head.hidden
    ? head.hidden.weights.map((w, i) => Math.max(0, dot(w, vector) + head.hidden!.bias[i]))
    : vector;
  const scores = Object.fromEntries(
    head.kinds.map((k, i) => [k, 1 / (1 + Math.exp(-(dot(head.weights[i], x) + head.bias[i])))])
  ) as Record<AskKind, number>;
  return { scores, kinds: head.kinds.filter((k) => scores[k] >= head.thresholds[k]) };
}

const loaded = new Map<string, AskHead | null>();

/** The head for `embedder` from `assets`, or null when it is not on this Mac. Read once. */
export function loadAskHead(assets: string, embedder: EmbedderName): AskHead | null {
  const file = join(assets, ASKS_DIR, `asks-${embedder}.json`);
  if (!loaded.has(file)) {
    let head: AskHead | null = null;
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as AskHead;
      head = raw.embedder === embedder ? raw : null;
    }
    loaded.set(file, head);
  }
  return loaded.get(file)!;
}
