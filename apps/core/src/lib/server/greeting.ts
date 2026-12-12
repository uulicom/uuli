// Uuli's first words on the landing page, made once in the chosen voice and kept on this Mac.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { uuliHome } from '@uuli/memory';
import { isUnavailable, type Unavailable } from '@uuli/platform';
import { sayable, speak, voiceChoice, voiceKey } from './voice.ts';
import { LEAD_IN_MS } from './wav.ts';

export const GREETING =
  "Hi, I'm Uuli. I'm really good at getting to know people. And I keep everything I learn about you right here, on your computer.";

export async function greetingAudio(): Promise<
  { audio: Buffer; type: string } | null | Unavailable
> {
  const choice = await voiceChoice();
  const dir = join(uuliHome(), 'voice');
  // The lead-in is part of the key, so a clip made before it changed is made again.
  const id = createHash('sha1')
    .update(`${voiceKey(choice)}-lead${LEAD_IN_MS}-${sayable(GREETING, choice)}`)
    .digest('hex')
    .slice(0, 12);
  for (const [ext, type] of [
    ['mp3', 'audio/mpeg'],
    ['wav', 'audio/wav']
  ] as const) {
    const file = join(dir, `greeting-${id}.${ext}`);
    if (existsSync(file)) return { audio: readFileSync(file), type };
  }
  const out = await speak(GREETING, choice);
  if (!out || isUnavailable(out)) return out;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `greeting-${id}.${out.type === 'audio/mpeg' ? 'mp3' : 'wav'}`),
    out.audio
  );
  return out;
}
