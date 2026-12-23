// Uuli's own voice (2026-12-04, docs/decisions/2026-12-04_uuli-speaks-with-its-own-voice.md):
// Kyutai's Pocket TTS, bundled. In assets/pocket-tts (fetched once by `npm run fetch-voice`):
//
//   <target>/pocket-tts[.exe]     Kyutai's program for this system (MIT)
//   model/english.yaml            the model's config, naming the two files beside it
//   model/model.safetensors       the English model with voice copying (CC BY 4.0, Kyutai)
//   model/tokenizer.json
//   voices/uuli.safetensors       Uuli's approved voice
//
// Without all of them there is no Uuli voice, never an error: the text remains available.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { assetsDir, bundledAssets } from './runtime.ts';

/** The Pocket TTS release Uuli bundles, and the systems it ships a program for. */
export const POCKET_TTS_TARGETS: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'win32-x64': 'x86_64-pc-windows-msvc'
};

export interface UuliVoiceFiles {
  program: string;
  /** The folder the config's relative paths start from. */
  folder: string;
  /** The config, relative to `folder`. */
  config: string;
  voice: string;
  /** Changes when the voice file does: for caching speech made once. */
  version: string;
}

/** The program, model and voice for this system, or null when any of them is missing. */
export function uuliVoiceFiles(): UuliVoiceFiles | null {
  const root = join(bundledAssets(), 'pocket-tts');
  // The speech engine runs in a separate process. Windows 11 on Arm can
  // run the checked x64 program alongside the native server and ONNX runtime.
  const target =
    process.platform === 'win32' && process.arch === 'arm64'
      ? 'win32-x64'
      : `${process.platform}-${process.arch}`;
  if (!POCKET_TTS_TARGETS[target]) return null;
  const program = join(
    root,
    target,
    process.platform === 'win32' ? 'pocket-tts.exe' : 'pocket-tts'
  );
  const folder = join(assetsDir(), 'pocket-tts', 'model');
  const voice = join(root, 'voices', 'uuli.safetensors');
  const needed = [
    program,
    join(folder, 'english.yaml'),
    join(folder, 'model.safetensors'),
    join(folder, 'tokenizer.json'),
    voice
  ];
  if (!needed.every((f) => existsSync(f))) return null;
  const v = statSync(voice);
  return {
    program,
    folder,
    config: 'english.yaml',
    voice,
    version: `${v.size}-${Math.round(v.mtimeMs)}`
  };
}
