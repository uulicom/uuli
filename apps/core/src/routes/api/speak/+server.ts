import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { speak, speakable } from '#lib/server/voice.ts';

/**
 * Uuli speaks: with the Mac's own voice (on the Mac), or with ElevenLabs on the user's own key
 * (the words leave for ElevenLabs, nothing else). A sentence naming a private chat's title is
 * said as "One private item." (`speakable`); with nothing left to say, 204.
 */
export async function POST({ request }) {
  const { text } = (await request.json()) as { text?: string };
  if (!text?.trim()) return new Response('empty', { status: 400 });
  const words = await speakable(text.slice(0, 1200));
  if (!words.trim()) return new Response(null, { status: 204 });
  const out = await speak(words, undefined, { checked: true });
  // No key and no system voice: the voice is off, which is not a failure.
  if (isUnavailable(out)) return json(out);
  if (!out) return new Response('voice failed', { status: 502 });
  return new Response(new Uint8Array(out.audio), {
    headers: { 'content-type': out.type, 'cache-control': 'no-store' }
  });
}
