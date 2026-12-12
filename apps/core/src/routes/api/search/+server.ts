import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import { nodesNow } from '#lib/server/nodes-now.ts';

/**
 * Meaning search over memory. Hidden items never come back. A claim the user replaced comes back
 * as what they told Uuli, read through the truth layer as Memory's map shows it (`nodesNow`).
 */
export async function GET({ url }) {
  const q = (url.searchParams.get('q') ?? '').trim();
  if (!q) return json({ hits: [] });
  const mem = await memory();
  const hits = await mem.search(await embedOne(q, { query: true }), {
    limit: Number(url.searchParams.get('limit') ?? 12)
  });
  return json({
    hits: await nodesNow(
      hits.map((h) => ({
        id: h.id,
        type: h.type,
        label: h.label,
        text: h.text,
        bucket: h.bucket,
        source: h.source,
        score: Number(h.score.toFixed(3))
      }))
    )
  });
}
