// Search and optional weights use the same pinned packs as Mac. A developer’s
// extra voices, evaluation models and other platform engines never reach NSIS.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dictationFiles } from '../../../packages/models/src/dictation-files.ts';
import { readManifest } from '../../../packages/models/scripts/shipping.ts';

const marker = 'runtime-packs';
const stamp = '1';

export function windowsModels(): Map<string, string> {
  // Kyutai Pocket TTS 3.3.0 from the v4.0.1 release (fetch-voice.mjs).
  // The program digest is for the extracted file, prior to any signing.
  const pins = new Map([
    [marker, createHash('sha256').update(stamp).digest('hex')],
    [
      'pocket-tts/win32-x64/pocket-tts.exe',
      '813cabfc2f8fc7a4e5310deda6025426b3164610dd9f3c3098a6078e5cc1895a'
    ],
    [
      'pocket-tts/win32-x64/LICENSE',
      '36516aefdc84c5d5a1e7485425913a22dbda69eb1930c5e84d6ae4972b5194b9'
    ],
    ['pocket-tts/NOTICE.txt', '066a1f0a6cc842c3f92bce6751ce27ba202bb2cd4c84fbfa1945f599b08cf57d'],
    ['pocket-tts/VERSIONS.json', '95f456249f8e796d7f2a0cc3287e7b931b8ab379c651043b985b60735708dcf1']
  ]);
  const { dictation, speechFiles } = readManifest();
  if (dictation) {
    for (const [file, , hash] of dictationFiles[dictation].files)
      pins.set('dictation/' + dictation + '/' + file, hash);
  }
  const voice = 'pocket-tts/voices/uuli.safetensors';
  if (!speechFiles[voice]) throw Error('Missing approved Uuli voice pin');
  pins.set(voice, speechFiles[voice]);
  return pins;
}

export function stageWindowsModels(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, marker), stamp);
  for (const name of windowsModels().keys()) {
    if (name === marker) continue;
    const source = join(from, name);
    // A local smoke test can run without models. check-bundle --windows
    // requires the entire set and verifies the actual copies before bundling.
    if (!existsSync(source)) continue;
    const dest = join(to, name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(source, dest);
  }
}
