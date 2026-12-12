import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';

/** How much full text Uuli keeps, by source and kind, and how much is read for meaning. Counts only. */
export async function GET() {
  const counts = await (await memory()).passageCounts();
  return json({
    kept: counts.reduce((n, c) => n + c.n, 0),
    embedded: counts.reduce((n, c) => n + c.embedded, 0),
    counts
  });
}
