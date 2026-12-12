// Stand-in embedders, so no test loads the model. Every vector has the model's 384 dimensions.
export const DIM = 384;

type Embedder = (texts: string[]) => Promise<number[][]>;

/** A unit vector along axis `i`. */
export const axis = (i: number): number[] =>
  Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));

/**
 * An embedder that gives each new text its own axis, so a text is nearest itself and nothing
 * else. After DIM texts the axes repeat.
 */
export function ownAxes(): Embedder {
  const seen = new Map<string, number>();
  return async (texts) =>
    texts.map((t) => {
      if (!seen.has(t)) seen.set(t, seen.size % DIM);
      return axis(seen.get(t)!);
    });
}

/** An embedder that gives the i-th text of each call axis i, so no two texts in a call are alike. */
export const byPlace: Embedder = async (texts) => texts.map((_, i) => axis(i % DIM));

/** An embedder that gives every text the same flat vector, so meaning tells nothing apart. */
export const sameVector: Embedder = async (texts) =>
  texts.map(() => new Array<number>(DIM).fill(0.05));

/** An embedder that gives every text the same unit vector, as long as the model's are. */
export const sameUnitVector: Embedder = async (texts) =>
  texts.map(() => Array.from({ length: DIM }, () => 1 / DIM ** 0.5));
