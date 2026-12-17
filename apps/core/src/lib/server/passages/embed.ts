// Passages get their vectors on this Mac, newest first, a batch at a time within a time budget:
// a run embeds up to `EMBED_PER_RUN`, the watcher's sweep a few hundred more each time, and the
// words index finds a passage until then.
import { totalmem } from 'node:os';
import { memory } from '@uuli/memory';
import { deferIndexing, embed, memoryPressure } from '@uuli/models';

/** The most passages one run embeds. */
export const EMBED_PER_RUN = 8_000;
/** How long a run may spend embedding. */
export const EMBED_RUN_MS = 150_000;
/** The most a sweep embeds, and how long it may take. */
export const EMBED_PER_SWEEP = 500;
export const EMBED_SWEEP_MS = 20_000;
// Fit a small Mac's batch in one model call so a press never reloads it mid-batch.
const BATCH = totalmem() <= 16 * 2 ** 30 ? 32 : 64;

/** What a passage is embedded as: its title, then its text, cut to what the model reads. */
export const embedText = (p: { title: string | null; text: string }): string =>
  (p.title && !p.text.startsWith(p.title) ? `${p.title}: ${p.text}` : p.text).slice(0, 1_000);

export interface Embedded {
  embedded: number;
  left: number;
}

/** Embeds up to `max` passages that have no vector yet, stopping after `ms`. */
export async function embedPassages(
  max: number,
  ms: number,
  onBatch?: (done: number) => void
): Promise<Embedded> {
  // One at a time: a sweep that comes while a run embeds leaves it to the run.
  if (g.uuliEmbedding) return { embedded: 0, left: -1 };
  g.uuliEmbedding = true;
  try {
    return await embedSome(max, ms, onBatch);
  } finally {
    g.uuliEmbedding = false;
  }
}

const g = globalThis as unknown as { uuliEmbedding?: boolean };

async function embedSome(
  max: number,
  ms: number,
  onBatch?: (done: number) => void
): Promise<Embedded> {
  const mem = await memory();
  const until = Date.now() + ms;
  let embedded = 0;
  while (embedded < max && Date.now() < until) {
    // Leave unfinished rows for the next sweep. Never mark a skipped passage as embedded.
    const pressure = memoryPressure();
    if (pressure === 'critical' || deferIndexing()) break;
    const batch = await mem.unembeddedPassages(
      Math.min(pressure === 'warning' ? 8 : BATCH, max - embedded)
    );
    if (!batch.length || deferIndexing() || memoryPressure() === 'critical') break;
    const vectors = await embed(batch.map(embedText));
    await mem.setPassageVectors(batch.map((p, i) => ({ id: p.id, embedding: vectors[i] })));
    embedded += batch.length;
    onBatch?.(embedded);
  }
  const left = (await mem.passageCounts()).reduce((n, c) => n + c.n - c.embedded, 0);
  return { embedded, left };
}
