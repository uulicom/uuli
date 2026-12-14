import { json } from '@sveltejs/kit';
import { changeModel, modelStatus } from '#lib/server/ai/dictation-models.ts';

export async function GET() {
  return json(await modelStatus());
}

export async function POST({ request }) {
  const data = await request.json().catch(() => null);
  const error = await changeModel(data?.action, data?.id, data?.language);
  return error ? json({ error }) : GET();
}
