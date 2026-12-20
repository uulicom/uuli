import { json } from '@sveltejs/kit';
import { modelStore, prepareLocalModels, searchPack } from '#lib/server/model-packs.ts';

export function GET() {
  return json(modelStore()?.status(searchPack()) ?? null, {
    headers: { 'cache-control': 'no-store' }
  });
}

export async function POST() {
  const store = modelStore();
  if (!store) return json(null);
  const pack = searchPack();
  try {
    await prepareLocalModels(store, pack);
    return json(store.status(pack));
  } catch {
    return json(store.status(pack), { status: 503 });
  }
}
