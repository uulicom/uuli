// Windows uses the offline files directly. Copy by name so a developer's
// extra voices, evaluation models and other platform engines never reach NSIS.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dictationFiles } from '../../../packages/models/src/dictation-files.ts';
import { runtimePacks } from '../../../packages/models/src/runtime.ts';
import { readManifest } from '../../../packages/models/scripts/shipping.ts';

export function windowsModels(): Map<string, string> {
  // Kyutai Pocket TTS 3.3.0 from the v4.0.1 release (fetch-voice.mjs).
  // The program digest is for the extracted file, prior to any signing.
  const pins = new Map([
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
  for (const pack of ['search', 'english', 'reactions', 'dictation', 'voice'] as const) {
    for (const { path, sha256 } of runtimePacks[pack].files) {
      // stageLicenses supplies the shared license texts.
      if (path === 'LICENSE' || path === 'NOTICE' || path.startsWith('licenses/')) continue;
      pins.set(path, sha256);
    }
  }
  const { dictation, speechFiles } = readManifest();
  if (dictation) {
    for (const [file, , hash] of dictationFiles[dictation].files)
      pins.set('dictation/' + dictation + '/' + file, hash);
  }
  for (const [path, hash] of Object.entries(speechFiles)) {
    if (pins.has(path) && pins.get(path) !== hash) throw Error('Voice manifests disagree: ' + path);
    pins.set(path, hash);
  }
  return pins;
}

export function stageWindowsModels(from: string, to: string) {
  for (const name of windowsModels().keys()) {
    const source = join(from, name);
    // A local smoke test can run without models. check-bundle --windows
    // requires the entire set and verifies the actual copies before bundling.
    if (!existsSync(source)) continue;
    const dest = join(to, name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(source, dest);
  }
}
