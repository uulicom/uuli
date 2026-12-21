import { record } from '#lib/server/diagnostics.ts';
import type { Fields } from '#lib/server/diagnostic-events.ts';
import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { takeSpeech } from '#lib/server/screen-speech.ts';
import { speak, speakable } from '#lib/server/voice.ts';

/**
 * Uuli speaks: with the local Pocket TTS voice, or with ElevenLabs on the user's own key
 * (the words leave for ElevenLabs, nothing else). A sentence naming a private chat's title is
 * said as "One private item." (`speakable`); with nothing left to say, 204.
 */
export async function POST({ request }) {
  const started = performance.now();
  let reason: Fields<'voice.synthesis'>['reason'] = 'failed';
  try {
    const { text, localOnly, exchange } = (await request.json()) as {
      text?: string;
      localOnly?: boolean;
      exchange?: unknown;
    };
    if (typeof text !== 'string' || !text.trim()) {
      reason = 'empty';
      return new Response('empty', { status: 400 });
    }
    const words = await speakable(text.slice(0, 1200));
    if (!words.trim()) {
      reason = 'skipped';
      return new Response(null, { status: 204 });
    }
    const prepared =
      localOnly === true && typeof exchange === 'string'
        ? await takeSpeech(exchange, words)
        : undefined;
    const out =
      prepared ??
      (await speak(words, localOnly === true ? { provider: 'uuli' } : undefined, {
        checked: true
      }));
    if (isUnavailable(out)) {
      reason = 'unavailable';
      return json(out);
    }
    if (!out) return new Response('voice failed', { status: 502 });
    reason = out.type === 'audio/mpeg' ? 'elevenlabs' : 'local';
    return new Response(new Uint8Array(out.audio), {
      headers: { 'content-type': out.type, 'cache-control': 'no-store' }
    });
  } finally {
    record(
      'voice.synthesis',
      { ms: Math.round(performance.now() - started), reason },
      reason === 'failed' ? 'error' : reason === 'unavailable' ? 'warn' : 'info'
    );
  }
}
