import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import {
  hasElevenKey,
  hasUuliVoice,
  saveElevenKey,
  saveVoice,
  voiceChoice,
  type VoiceChoice
} from '#lib/server/voice.ts';

export async function GET() {
  const [choice, hasKey] = await Promise.all([voiceChoice(), hasElevenKey()]);
  const uuliVoice = hasUuliVoice();
  return json({
    choice,
    uuliVoice,
    hasKey,
    ...(!uuliVoice && !hasKey
      ? { unavailable: true, reason: 'This copy is missing the local voice.' }
      : {})
  });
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
