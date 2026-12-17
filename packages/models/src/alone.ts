// One text per model call, on whichever thread runs the model.

/**
 * Runs the model on one text per call and gives the vectors as one batch. In a batch, the model's
 * output for a text shifts slightly with the texts beside it, so the same text would get a
 * different vector whenever its neighbours change, and topics and search would move with them.
 */
export async function eachAlone(
  run: (
    texts: string[],
    opts: { pooling: 'mean' | 'cls'; normalize: boolean }
  ) => Promise<{ data: Float32Array; dims: number[] }>,
  texts: string[],
  pooling: 'mean' | 'cls'
): Promise<{ data: Float32Array; dims: number[] }> {
  const parts: Float32Array[] = [];
  for (const t of texts) {
    // Give a short interactive request a turn between items in an indexing batch.
    if (parts.length) await new Promise<void>((resolve) => setImmediate(resolve));
    parts.push((await run([t], { pooling, normalize: true })).data);
  }
  const d = parts[0]?.length ?? 0;
  const data = new Float32Array(parts.length * d);
  parts.forEach((p, i) => data.set(p, i * d));
  return { data, dims: [parts.length, d] };
}
