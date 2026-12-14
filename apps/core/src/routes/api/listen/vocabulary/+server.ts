import { json } from '@sveltejs/kit';
import { saveVocabulary, vocabulary } from '#lib/server/vocabulary.ts';

export async function GET() {
  return json({ entries: await vocabulary() });
}

export async function POST({ request }) {
  const body = await request.json().catch(() => null);
  return json(await saveVocabulary(body?.entries));
}
