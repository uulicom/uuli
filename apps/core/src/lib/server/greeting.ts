// Fixed onboarding clips, generated and cached locally even before a privacy mode is selected.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memory, uuliHome } from '@uuli/memory';
import { isUnavailable, type Unavailable } from '@uuli/platform';
import { sayable, speak, voiceKey, type VoiceChoice } from './voice.ts';
import { LEAD_IN_MS } from './wav.ts';

export async function greetingAudio(
  text: string
): Promise<{ audio: Buffer; type: string } | null | Unavailable> {
  if (process.env.UULI_RESOURCES) {
    const file = join(
      process.env.UULI_RESOURCES,
      'server/setup-clips',
      createHash('sha256').update(text).digest('hex') + '.m4a'
    );
    if (existsSync(file)) return { audio: readFileSync(file), type: 'audio/mp4' };
  }
  const saved = await (await memory()).getSetting<VoiceChoice>('voice');
  const choice: VoiceChoice = { provider: 'uuli', nameAs: saved?.nameAs };
  const dir = join(uuliHome(), 'voice');
  // The lead-in is part of the key, so a clip made before it changed is made again.
  const id = createHash('sha1')
    .update(`${voiceKey(choice)}-lead${LEAD_IN_MS}-${sayable(text, choice)}`)
    .digest('hex')
    .slice(0, 12);
  const file = join(dir, `greeting-${id}.wav`);
  if (existsSync(file)) return { audio: readFileSync(file), type: 'audio/wav' };
  const out = await speak(text, choice);
  if (!out || isUnavailable(out)) return out;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, out.audio);
  return out;
}
