import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { speak, type VoiceChoice } from '#lib/server/voice.ts';

/** A short sample in a voice the user is trying, before they keep it. */
export async function POST({ request }) {
  const { choice } = (await request.json()) as { choice: VoiceChoice };
  const out = await speak("Hi, I'm Uuli. This is how I'd sound.", choice);
  if (isUnavailable(out)) return json(out);
  if (!out) return new Response('voice failed', { status: 502 });
  return new Response(new Uint8Array(out.audio), { headers: { 'content-type': out.type } });
}
