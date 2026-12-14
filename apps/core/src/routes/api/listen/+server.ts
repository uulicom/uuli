import { json } from '@sveltejs/kit';
import {
  dictate,
  DictationDownloadError,
  transcribeBase
} from '#lib/server/ai/dictation-models.ts';
import { applyVocabulary, refineUuli, vocabulary } from '#lib/server/vocabulary.ts';

/** Hold to talk: the page posts 16 kHz mono float samples; Uuli hears them on this Mac. */
export async function POST({ request, url }) {
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 1600 * 4) return json({ text: '' });
  const dictation = url.searchParams.get('mode') === 'dictation';
  const entries = dictation ? await vocabulary() : [];
  const samples = new Float32Array(buf);
  try {
    const first = applyVocabulary(
      dictation ? await dictate(samples) : await transcribeBase(samples),
      entries
    );
    const text = await refineUuli(first, entries, () => transcribeBase(samples, true));
    return json({ text });
  } catch (error) {
    if (error instanceof DictationDownloadError)
      return json({ error: error.message }, { status: 503 });
    throw error;
  }
}
