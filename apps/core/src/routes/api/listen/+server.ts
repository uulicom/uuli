import { record } from '#lib/server/diagnostics.ts';
import type { Fields } from '#lib/server/diagnostic-events.ts';
import { json } from '@sveltejs/kit';
import {
  dictate,
  DictationDownloadError,
  transcribeBase
} from '#lib/server/ai/dictation-models.ts';
import { applyVocabulary, refineUuli, vocabulary } from '#lib/server/vocabulary.ts';

/** Hold to talk: the page posts 16 kHz mono float samples; Uuli hears them on this Mac. */
export async function POST({ request, url }) {
  const dictation = url.searchParams.get('mode') === 'dictation';
  const started = performance.now();
  let reason: Fields<'voice.transcription'>['reason'] = 'failed';
  try {
    const buf = await request.arrayBuffer();
    if (buf.byteLength < 1600 * 4) {
      reason = 'short';
      return json({ text: '' });
    }
    const entries = dictation ? await vocabulary() : [];
    const samples = new Float32Array(buf);
    const first = applyVocabulary(
      dictation ? await dictate(samples) : await transcribeBase(samples),
      entries
    );
    const text = await refineUuli(first, entries, () => transcribeBase(samples, true));
    reason = text.trim() ? 'ok' : 'empty';
    return json({ text });
  } catch (error) {
    if (error instanceof DictationDownloadError) {
      reason = 'model-unavailable';
      return json({ error: error.message }, { status: 503 });
    }
    throw error;
  } finally {
    record(
      'voice.transcription',
      { dictation, ms: Math.round(performance.now() - started), reason },
      reason === 'failed' || reason === 'model-unavailable' ? 'error' : 'info'
    );
  }
}
