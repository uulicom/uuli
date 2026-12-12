import { json } from '@sveltejs/kit';
import { isUnavailable, unavailable } from '@uuli/platform';
import {
  hasElevenKey,
  hasUuliVoice,
  macVoices,
  saveElevenKey,
  saveVoice,
  voiceChoice,
  type VoiceChoice
} from '#lib/server/voice.ts';

/**
 * The voice Uuli speaks with, whether Uuli's own voice is bundled here (`uuliVoice`), whether the
 * user's own ElevenLabs key is in their Keychain, and the Mac's voices. With none of Uuli's own
 * voice, a key or a system voice, also `unavailable` and the reason: the voice is off.
 */
export async function GET() {
  const [choice, key, voices] = await Promise.all([voiceChoice(), hasElevenKey(), macVoices()]);
  const own = hasUuliVoice();
  const off = key || own ? null : unavailable('system-voice');
  return json({ choice, uuliVoice: own, hasKey: key, macVoices: voices, ...off });
}

/** { choice?, key? }: a new voice, or the user's ElevenLabs key ('' removes it). */
export async function POST({ request }) {
  const body = (await request.json()) as { choice?: VoiceChoice; key?: string };
  const saved = typeof body.key === 'string' ? await saveElevenKey(body.key) : undefined;
  if (body.choice) await saveVoice(body.choice);
  // No keychain on this system: the key is not kept anywhere, and the page says why.
  if (isUnavailable(saved)) return json({ ok: false, ...saved });
  return json({ ok: saved !== false });
}
