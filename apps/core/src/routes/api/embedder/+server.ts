import { json } from '@sveltejs/kit';
import { isEmbedderName } from '@uuli/models';
import { embedderState, switchEmbedder } from '#lib/server/embedder.ts';

/**
 * The model Uuli reads meaning with, which ones are on this Mac, and how far reading every stored
 * vector again has got (docs/decisions/2026-12-04_uuli-reads-every-language.md).
 */
export function GET() {
  return json(embedderState());
}

/** { model }: switch to it and read everything again in the background. */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as { model?: unknown };
  if (!isEmbedderName(body.model))
    return json({ ok: false, why: 'Unknown model.' }, { status: 400 });
  const ok = await switchEmbedder(body.model);
  if (!ok) return json({ ok: false, why: 'That model is not on this computer.' }, { status: 409 });
  return json({ ok: true, ...embedderState() });
}
