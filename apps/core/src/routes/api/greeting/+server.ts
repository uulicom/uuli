import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { GREETING, greetingAudio } from '#lib/server/greeting.ts';

/** Uuli's greeting, as audio. Made once in the chosen voice, then served from this Mac. */
export async function GET() {
  const out = await greetingAudio();
  if (isUnavailable(out)) return json(out);
  if (!out) return new Response('no voice', { status: 503 });
  return new Response(new Uint8Array(out.audio), {
    headers: { 'content-type': out.type, 'x-uuli-text': encodeURIComponent(GREETING) }
  });
}
