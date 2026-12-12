// Uuli's voice: Uuli's own by default, made on this computer by the bundled Pocket TTS program
// (docs/decisions/2026-12-04_uuli-speaks-with-its-own-voice.md); the system's own; or ElevenLabs
// on the user's own key from their Keychain. The app never ships or uses New Altitude's key. If
// Uuli's own voice fails, the system voice speaks. Where the platform has neither (Linux), the
// voice is off and says why.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory } from '@uuli/memory';
import { uuliVoiceFiles } from '@uuli/models';
import {
  available,
  isUnavailable,
  speakToFile,
  speakWithModel,
  systemVoices,
  type SystemVoice,
  type Unavailable
} from '@uuli/platform';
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
  provider: 'uuli' | 'mac' | 'elevenlabs';
  /** The Mac voice's name as `say -v` knows it: "Ava (Premium)". */
  macVoice?: string;
  elevenVoiceId?: string;
  elevenVoiceName?: string;
  /** How the Mac's voice and Uuli's own say "Uuli", as a spelling they read right ("Oolee" by default). */
  nameAs?: string;
}

/** The Mac's voices in the user's language family, best first; none off the Mac. */
export async function macVoices(): Promise<SystemVoice[]> {
  const voices = await systemVoices();
  return isUnavailable(voices) ? [] : voices;
}

/** The user's ElevenLabs key, or null when there is none or no keychain to keep it in. */
async function elevenKey(): Promise<string | null> {
  const key = await readSecret(ELEVEN_KEY);
  return isUnavailable(key) ? null : key;
}

export async function hasElevenKey(): Promise<boolean> {
  return !!(await elevenKey());
}

/** Whether Uuli's own voice can speak here: the program, its model and the voice are bundled. */
export function hasUuliVoice(): boolean {
  return available('uuli-voice') && uuliVoiceFiles() !== null;
}

/**
 * What Uuli speaks with: the saved choice; with none, Uuli's own voice where it is bundled, else
 * ElevenLabs if the user's own key is in their Keychain, else the computer's voice.
 */
export async function voiceChoice(): Promise<VoiceChoice> {
  const saved = await (await memory()).getSetting<VoiceChoice>('voice');
  if (saved?.provider === 'uuli' && hasUuliVoice()) return saved;
  if (saved?.provider === 'elevenlabs' && (await hasElevenKey())) return saved;
  if (saved?.provider === 'mac') return saved;
  if (!saved && hasUuliVoice()) return { provider: 'uuli' };
  if (!saved && (await hasElevenKey())) return { provider: 'elevenlabs' };
  const best = (await macVoices())[0];
  return { provider: 'mac', macVoice: saved?.macVoice ?? best?.name ?? 'Samantha' };
}

export async function saveVoice(choice: VoiceChoice) {
  await (await memory()).setSetting('voice', choice);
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

/**
 * How names are said, for the Mac's voices, which spell "Uuli" out. A respelling, since Premium
 * voices ignore phoneme codes; only the words sent to the voice change, never the captions.
 */
export const DEFAULT_NAME_AS = 'Oolee';

/**
 * The text as the chosen voice should read it: the name respelled for the Mac's voice and Uuli's
 * own, and for Uuli's own, breaks where a long run has none (`pace`).
 */
export function sayable(text: string, c: VoiceChoice): string {
  if (c.provider === 'elevenlabs') return text;
  const as = c.nameAs?.trim() || DEFAULT_NAME_AS;
  const named = text.replace(/\bUuli\b/gi, as);
  return c.provider === 'uuli' ? pace(named) : named;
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
async function speakOwn(words: string, c: VoiceChoice): Promise<Buffer | null> {
  const files = uuliVoiceFiles();
  if (!files) return null;
  const dir = mkdtempSync(join(tmpdir(), 'uuli-voice-'));
  try {
    const wavFile = join(dir, 'voice.wav');
    const made = await speakWithModel({ ...files, text: sayable(words, c), wavFile });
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
  const cut = text.slice(0, 1200);
  const words = (opts.checked ? cut : await speakable(cut)).trim();
  if (!words) return null;
  if (c.provider === 'uuli') {
    const audio = await speakOwn(words, c);
    if (audio) return { audio, type: 'audio/wav' };
    // Not bundled here, or the program failed: this computer speaks instead.
  }
  const key = c.provider === 'elevenlabs' ? await elevenKey() : null;
  if (key) {
    // Only what the speech gate keeps goes to ElevenLabs. When it holds every line, the system
    // voice speaks instead, since those words never leave.
    const sealed = await (await openGate('speech')).sealValue(words);
    const audio = sealed.text.trim()
      ? await elevenSpeech(key, c.elevenVoiceId ?? DEFAULT_ELEVEN_VOICE, sealed)
      : null;
    if (audio) return { audio, type: 'audio/mpeg' };
    // ElevenLabs failed: the system voice speaks, so Uuli is never silent.
  }
  const dir = mkdtempSync(join(tmpdir(), 'uuli-say-'));
  try {
    const input = join(dir, 'words.txt');
    const output = join(dir, 'voice.wav');
    writeFileSync(input, sayable(words, { ...c, provider: 'mac' }));
    const voice = c.macVoice ?? (await macVoices())[0]?.name ?? 'Samantha';
    const made = await speakToFile({ voice, textFile: input, wavFile: output });
    if (isUnavailable(made)) return made;
    if (!made) return null;
    return { audio: withLeadIn(readFileSync(output)), type: 'audio/wav' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A key for caching speech made once (the greeting): changes when the voice does. */
export function voiceKey(c: VoiceChoice): string {
  if (c.provider === 'uuli') return `uuli-${uuliVoiceFiles()?.version ?? 'none'}`;
  return c.provider === 'elevenlabs'
    ? `eleven-${c.elevenVoiceId ?? DEFAULT_ELEVEN_VOICE}`
    : `mac-${c.macVoice ?? 'default'}`;
}
