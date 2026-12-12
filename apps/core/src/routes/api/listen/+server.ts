import { json } from '@sveltejs/kit';
import { transcribe } from '@uuli/models';

/** Hold to talk: the page posts 16 kHz mono float samples; Whisper hears them on this Mac. */
export async function POST({ request }) {
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 1600 * 4) return json({ text: '' });
  const text = await transcribe(new Float32Array(buf));
  return json({ text });
}
