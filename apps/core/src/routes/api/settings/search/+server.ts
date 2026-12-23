import { json } from '@sveltejs/kit';
import { canEmbed, embed, embedderName, embedOne, similarity } from '@uuli/models';
import { os } from '@uuli/platform';
import { availableSetting, settingsFor } from '#lib/settings/catalog.ts';

// Only the public catalog is indexed. A search never reads memory or starts a model download.
const rows = settingsFor(os).filter(
  (row) => row.id !== 'debug' && (os !== 'linux' || availableSetting(row.id, false, os))
);
let cache: { model: string; vectors: Promise<number[][]> } | undefined;

async function related(query: string, signal: AbortSignal) {
  if (!canEmbed() || signal.aborted) return [];
  const model = embedderName();
  if (cache?.model !== model) {
    const vectors = embed(rows.map((row) => row.title + '. ' + row.about + ' ' + row.aliases));
    cache = { model, vectors };
    void vectors.catch(() => {
      if (cache?.vectors === vectors) cache = undefined;
    });
  }
  const matrix = await cache.vectors;
  if (signal.aborted || model !== embedderName()) return [];
  const question = await embedOne(query, { query: true });
  if (signal.aborted || model !== embedderName()) return [];

  // Both models return unit vectors. Keep only close alternatives on their shared scale.
  const ranked = matrix
    .map((vector, i) => ({
      id: rows[i].id,
      score: similarity(vector, question)
    }))
    .sort((a, b) => b.score - a.score);
  return ranked
    .slice(0, 3)
    .filter((hit) => hit.score >= 0.64 && hit.score >= ranked[0].score - 0.045)
    .map((hit) => hit.id);
}

export async function POST({ request }: { request: Request }) {
  const body = await request.json().catch(() => null);
  const query = typeof body?.query === 'string' ? body.query.trim() : '';
  const ids =
    query.length >= 4 && query.length <= 256
      ? await related(query, request.signal).catch(() => [])
      : [];
  return json({ ids }, { headers: { 'cache-control': 'no-store' } });
}
