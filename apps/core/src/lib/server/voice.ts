// Uuli uses the bundled Pocket TTS voice unless the user selects ElevenLabs.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory } from '@uuli/memory';
import { ensureModel } from './model-packs.ts';
import { uuliVoiceFiles, usesPacks } from '@uuli/models';
import { available, isUnavailable, speakWithModel, type Unavailable } from '@uuli/platform';
import { elevenSpeech, elevenVoiceList, type ElevenVoice } from './ai/eleven.ts';
import { markedPrivate } from './chat-privacy.ts';
import { openGate } from './gate/index.ts';
import { pace } from './pace.ts';
import { withLeadIn } from './wav.ts';
import { deleteSecret, readSecret, saveSecret } from './secrets.ts';

export const KEY_SERVICE = 'ai.uuli.elevenlabs';
const ELEVEN_KEY = { service: KEY_SERVICE, account: 'elevenlabs' };
/** A warm ElevenLabs library voice, used until the user picks one from their account. */
export const DEFAULT_ELEVEN_VOICE = '56bWURjYFHyYyVf490Dp';

export interface VoiceChoice {
  /** `uuli`: Uuli's own voice, made on this computer. */
  provider: 'uuli' | 'elevenlabs';
  elevenVoiceId?: string;
  elevenVoiceName?: string;
}

/** The user's ElevenLabs key, or null when there is none or no keychain to keep it in. */
async function elevenKey(): Promise<string | null> {
  const key = await readSecret(ELEVEN_KEY);
  return isUnavailable(key) ? null : key;
}

export async function hasElevenKey(): Promise<boolean> {
  return !!(await elevenKey());
}

/** Whether Uuli's own voice can speak here: the Mac release can fetch the model on demand. */
export function hasUuliVoice(): boolean {
  return available('uuli-voice') && (usesPacks() || uuliVoiceFiles() !== null);
}

// Older profiles and clients may include a pronunciation override. Keep only voice selection.
function selection(choice: VoiceChoice): VoiceChoice {
  if (choice.provider !== 'elevenlabs') return { provider: 'uuli' };
  const { provider, elevenVoiceId, elevenVoiceName } = choice;
  return { provider, elevenVoiceId, elevenVoiceName };
}

// A legacy Mac voice setting or a missing key returns to local speech.
export async function voiceChoice(): Promise<VoiceChoice> {
  const saved = await (await memory()).getSetting<VoiceChoice>('voice');
  if (saved?.provider === 'elevenlabs' && (await hasElevenKey())) return selection(saved);
  return { provider: 'uuli' };
}

export async function saveVoice(choice: VoiceChoice) {
  await (await memory()).setSetting('voice', selection(choice));
}

/** Keeps the user's key in their login Keychain; an empty key removes it. */
export function saveElevenKey(key: string): Promise<boolean | Unavailable> {
  if (!key.trim()) return deleteSecret(ELEVEN_KEY);
  return saveSecret({ ...ELEVEN_KEY, label: 'Uuli: ElevenLabs key' }, key.trim());
}

/** The voices in the user's own ElevenLabs account. */
export async function elevenVoices(): Promise<ElevenVoice[] | null> {
  const key = await elevenKey();
  return key ? elevenVoiceList(key) : null;
}

/** Respell Uuli and add natural pauses for the bundled model. */
export function sayable(text: string, c: VoiceChoice): string {
  if (c.provider === 'elevenlabs') return text;
  return pace(text.replace(/\bUuli\b/gi, 'Oolee'));
}

/** The most chats whose titles are read for what Uuli may not say aloud. */
const CHATS_READ = 300;

/** What Uuli says aloud in place of a sentence that names a private chat. */
export const PRIVATE_SAID = 'One private item.';

/**
 * Words with every sentence that says one of these titles said as "One private item." in its
 * place, once for a run of them. A line break stays a line break. Pure.
 */
export function unsaid(text: string, titles: readonly string[]): string {
  const named = titles.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3);
  // Sentences with what came between them, so a line break stays a line break.
  const parts = text.split(/((?<=[.!?])[ \t]+|\n+)/);
  let out = '';
  let last = '';
  for (let i = 0; i < parts.length; i += 2) {
    const p = parts[i];
    const gap = parts[i + 1] ?? '';
    if (!p.trim()) {
      out += p + gap;
      continue;
    }
    const lower = p.toLowerCase();
    if (!named.some((t) => lower.includes(t))) {
      out += p + gap;
      last = p;
    } else if (last !== PRIVATE_SAID) {
      out += PRIVATE_SAID + gap;
      last = PRIVATE_SAID;
    } else out = out.replace(/[ \t]*$/, '') + (gap.includes('\n') ? gap : ' ');
  }
  return out.trim();
}

/**
 * Words as Uuli may say them aloud: a sentence that says the title of a private chat is said as
 * "One private item." Uuli never speaks a private chat's title. When the chats cannot be read,
 * nothing is said rather than a private title.
 */
export async function speakable(text: string): Promise<string> {
  try {
    const db = (await memory()).db;
    const chats = await db.query<{
      id: string;
      title: string;
      created_at: string;
      title_private: boolean | null;
    }>(`select id, title, created_at, title_private from chats order by updated_at desc limit $1`, [
      CHATS_READ
    ]);
    // Read by words, never by meaning: speaking must not wait on a model.
    const hidden = await markedPrivate(chats.rows);
    const titles = chats.rows.filter((c) => hidden.has(c.id)).map((c) => c.title);
    return unsaid(text, titles);
  } catch (e) {
    console.error('uuli: what may be said aloud could not be read', e);
    return '';
  }
}

/** Speech in Uuli's own voice, or null when it could not be made here. */
async function speakOwn(words: string): Promise<Buffer | null> {
  try {
    await ensureModel('voice');
  } catch {
    return null;
  }
  const files = uuliVoiceFiles();
  if (!files) return null;
  const dir = mkdtempSync(join(tmpdir(), 'uuli-voice-'));
  try {
    const wavFile = join(dir, 'voice.wav');
    const made = await speakWithModel({
      ...files,
      text: sayable(words, { provider: 'uuli' }),
      wavFile
    });
    return made === true ? withLeadIn(readFileSync(wavFile)) : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Speech for `text` in the chosen voice, or null. Unavailable when no voice exists here. */
export async function speak(
  text: string,
  choice?: VoiceChoice,
  /** The words already went through `speakable`. */
  opts: { checked?: boolean } = {}
): Promise<{ audio: Buffer; type: string } | null | Unavailable> {
  const c = choice ?? (await voiceChoice());
  if (c.provider !== 'elevenlabs' && !hasUuliVoice())
    return { unavailable: true, reason: 'This copy is missing the local voice.' };
  const cut = text.slice(0, 1200);
  const words = (opts.checked ? cut : await speakable(cut)).trim();
  if (!words) return null;
  if (c.provider === 'elevenlabs') {
    const key = await elevenKey();
    if (key) {
      const sealed = await (await openGate('speech')).sealValue(words);
      const audio = sealed.text.trim()
        ? await elevenSpeech(key, c.elevenVoiceId ?? DEFAULT_ELEVEN_VOICE, sealed)
        : null;
      if (audio) return { audio, type: 'audio/mpeg' };
    }
  }
  const audio = await speakOwn(words);
  return audio ? { audio, type: 'audio/wav' } : null;
}

/** Skip old greetings cached with the former system fallback. */
export function voiceKey(c: VoiceChoice): string {
  const version = uuliVoiceFiles()?.version ?? 'none';
  return c.provider === 'elevenlabs'
    ? 'eleven-v2-' + (c.elevenVoiceId ?? DEFAULT_ELEVEN_VOICE) + '-' + version
    : 'uuli-v2-' + version;
}
