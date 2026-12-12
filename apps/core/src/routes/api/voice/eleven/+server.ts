import { json } from '@sveltejs/kit';
import { elevenVoices } from '#lib/server/voice.ts';

/** The voices in the user's own ElevenLabs account; 401 when the key is missing or refused. */
export async function GET() {
  const voices = await elevenVoices();
  if (!voices) return json({ voices: [] }, { status: 401 });
  return json({ voices });
}
