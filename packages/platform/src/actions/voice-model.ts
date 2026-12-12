// Uuli's own voice (2026-12-04, docs/decisions/2026-12-04_uuli-speaks-with-its-own-voice.md):
// speech made on this computer by Kyutai's Pocket TTS program, bundled for each system it is
// built for (macOS, Windows and Linux), with its model and a voice file beside it. One short run
// per line: the program loads in about 40 ms and needs no server. It reads only the files it is
// given and never goes online (`HF_HUB_OFFLINE`).
import { runAction } from './run.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

export interface ModelSpeech {
  /** The Pocket TTS program. */
  program: string;
  /** The folder the model's config names its weights and tokenizer from. */
  folder: string;
  /** The config, as a path inside `folder`. */
  config: string;
  /** The voice: a .safetensors voice file. */
  voice: string;
  /** The words, as they should be read. */
  text: string;
  /** Where the speech is written: 16-bit mono WAV at 24 kHz. */
  wavFile: string;
}

/** Speaks `text` into `wavFile` with the bundled model and voice. True when made. */
export async function speakWithModel(speech: ModelSpeech): Promise<boolean | Unavailable> {
  const off = unavailable('uuli-voice');
  if (off) return off;
  const r = await runAction(
    speech.program,
    [
      'generate',
      '--quiet',
      '--config',
      speech.config,
      '--voice',
      speech.voice,
      // One argument with `=`, so words that start with a dash are never read as an option.
      `--text=${speech.text}`,
      '--output-path',
      speech.wavFile
    ],
    {
      cwd: speech.folder,
      env: { ...process.env, HF_HUB_OFFLINE: '1' },
      timeoutMs: 60_000
    }
  );
  return r.ok;
}
