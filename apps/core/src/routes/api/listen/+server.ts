import { record } from '#lib/server/diagnostics.ts';
import type { Fields } from '#lib/server/diagnostic-events.ts';
import { json } from '@sveltejs/kit';
import { transcribe } from '@uuli/models';
import {
  selectedSpeechModel,
  SpeechModelUnavailable,
  SpeechDownloading
} from '#lib/server/ai/dictation-models.ts';
import { applyVocabulary, refineUuli, vocabulary } from '#lib/server/vocabulary.ts';

/** Hold to talk: the page posts 16 kHz mono float samples; Uuli hears them on this Mac. */
export async function POST({ request, url }) {
  const mode = url.searchParams.get('mode');
  const dictation = mode === 'dictation';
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
    try {
      const model = await selectedSpeechModel();
      const first = applyVocabulary(
        await transcribe(samples, { model, preview: mode === 'preview' }),
        entries
      );
      const text =
        dictation && model.engine === 'english'
          ? await refineUuli(first, entries, () => transcribe(samples, { model, hintUuli: true }))
          : first;
      reason = text.trim() ? 'ok' : 'empty';
      return json({ text });
    } catch (error) {
      if (error instanceof SpeechDownloading) {
        reason = 'downloading';
        return json(error.status(), { status: 202 });
      }
      if (error instanceof SpeechModelUnavailable) reason = 'model-unavailable';
      return json({ error: 'Could not use the selected speech model.' }, { status: 503 });
    }
  } finally {
    record(
      'voice.transcription',
      { dictation, ms: Math.round(performance.now() - started), reason },
      reason === 'failed' || reason === 'model-unavailable' ? 'error' : 'info'
    );
  }
}
