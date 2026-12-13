import { sharingSignal } from '../mcp-grants.ts';
// ElevenLabs, with the user's own key: the spoken words and the voice list. Each request goes out
// inside `recorded` with its own time limit. The words arrive sealed by the speech gate. The key
// comes from the caller (Keychain) and is sent only as a header, never written to a row.
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { openGate, type SealedText } from '../gate/index.ts';
import { recorded } from './ledger.ts';

const MODEL = 'eleven_multilingual_v2';
/** Speech for up to 1,200 characters is made in seconds; past this, the Mac speaks instead. */
const SPEECH_MS = 30_000;
const VOICES_MS = 10_000;

export interface ElevenVoice {
  id: string;
  name: string;
  /** "premade", "cloned", "professional", "generated". */
  category: string;
  description: string;
  preview: string | null;
}

interface VoicesBody {
  voices: {
    voice_id: string;
    name: string;
    category?: string;
    labels?: Record<string, string>;
    preview_url?: string;
  }[];
}

/**
 * `words` spoken in the voice, as MP3, or null when ElevenLabs refused, failed, ran past `ms`,
 * or the request could not be recorded (then nothing is sent).
 */
export async function elevenSpeech(
  key: string,
  voiceId: string,
  words: SealedText<'speech'>,
  ms = SPEECH_MS
): Promise<Buffer | null> {
  const signal = AbortSignal.any([sharingSignal(), AbortSignal.timeout(ms)]);
  if ((await (await memory()).getSetting<AccessChoice>('access'))?.privateMode) return null;
  const r = await recorded(
    {
      gate: words.gate,
      to: 'elevenlabs',
      profile: null,
      model: MODEL,
      tools: false,
      bytes: Buffer.byteLength(words.text),
      pieces: null
    },
    () =>
      outcome(async () => {
        const res = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`,
          {
            method: 'POST',
            headers: {
              'xi-api-key': key,
              'content-type': 'application/json',
              accept: 'audio/mpeg'
            },
            body: JSON.stringify({
              text: words.text,
              model_id: MODEL,
              voice_settings: {
                stability: 0.45,
                similarity_boost: 0.8,
                style: 0.25,
                use_speaker_boost: true
              }
            }),
            signal
          }
        );
        return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      })
  );
  return r.ledgerId === null ? null : r.out.value;
}

/** The voices in the user's own ElevenLabs account, or null as `elevenSpeech` gives null. */
export async function elevenVoiceList(key: string, ms = VOICES_MS): Promise<ElevenVoice[] | null> {
  const signal = AbortSignal.any([sharingSignal(), AbortSignal.timeout(ms)]);
  if ((await (await memory()).getSetting<AccessChoice>('access'))?.privateMode) return null;
  const r = await recorded(
    {
      gate: await openGate('voice-list'),
      to: 'elevenlabs',
      profile: null,
      model: null,
      tools: false,
      bytes: 0,
      pieces: null
    },
    () =>
      outcome(async () => {
        const res = await fetch('https://api.elevenlabs.io/v1/voices', {
          headers: { 'xi-api-key': key },
          signal
        });
        if (!res.ok) return null;
        const j = (await res.json()) as VoicesBody;
        return j.voices.map((v) => ({
          id: v.voice_id,
          name: v.name,
          category: v.category ?? '',
          description: Object.values(v.labels ?? {}).join(', '),
          preview: v.preview_url ?? null
        }));
      })
  );
  return r.ledgerId === null ? null : r.out.value;
}

/**
 * One request's outcome for its ledger row: answered when it gave a value. A request that
 * failed or timed out is logged by its error's name only, so no header can reach the log.
 */
async function outcome<T>(
  request: () => Promise<T | null>
): Promise<{ ok: boolean; tokens: null; value: T | null }> {
  try {
    const value = await request();
    return { ok: value !== null, tokens: null, value };
  } catch (e) {
    console.error(`uuli: ElevenLabs did not answer (${e instanceof Error ? e.name : 'unknown'})`);
    return { ok: false, tokens: null, value: null };
  }
}
