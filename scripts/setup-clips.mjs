// Render only the setup script. No personal text or network is involved.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SETUP_SCRIPT } from '../apps/core/src/lib/flow/setup-script.ts';
import { pace } from '../apps/core/src/lib/server/pace.ts';
import { withLeadIn } from '../apps/core/src/lib/server/wav.ts';
import manifest from '../packages/models/shipping.json' with { type: 'json' };

const assets = resolve(process.argv[2]);
const out = resolve(process.argv[3]);
const voice = join(assets, 'pocket-tts');
const digest = (data) => createHash('sha256').update(data).digest('hex');
for (const [path, expected] of Object.entries(manifest.speechFiles)) {
  if (digest(readFileSync(join(assets, path))) !== expected) throw Error('Unexpected ' + path);
}
mkdirSync(out);
const lines = [...new Set(Object.values(SETUP_SCRIPT).flat())];
const clips = {};
let bytes = 0;
for (const line of lines) {
  const id = digest(line);
  const wav = join(out, 'render.wav');
  const file = join(out, id + '.m4a');
  execFileSync(
    join(voice, 'darwin-arm64/pocket-tts'),
    [
      'generate',
      '--quiet',
      '--config',
      'english.yaml',
      '--voice',
      join(voice, 'voices/uuli.safetensors'),
      '--text=' + pace(line.replace(/\bUuli\b/gi, 'Oolee')),
      '--output-path',
      wav
    ],
    { cwd: join(voice, 'model'), env: { HF_HUB_OFFLINE: '1' }, timeout: 60000 }
  );
  const pcm = withLeadIn(readFileSync(wav));
  if (pcm.length < 12000) throw Error('Empty greeting');
  writeFileSync(wav, pcm);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-i',
    wav,
    '-c:a',
    'aac',
    '-b:a',
    '64000',
    file
  ]);
  unlinkSync(wav);
  bytes += statSync(file).size;
  clips[id] = digest(readFileSync(file));
}
writeFileSync(join(out, 'clips.json'), JSON.stringify(clips, null, 2));
console.log({ lines: lines.length, bytes });
