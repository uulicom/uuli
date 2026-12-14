import { AutomaticSpeechRecognitionPipeline, pipeline, Tensor } from '@huggingface/transformers';
import { loadCohere2 } from './cohere.ts';
import { loadParakeet } from './parakeet.ts';
import { underLoadLock } from './load-lock.ts';

const chunks = { chunk_length_s: 30, stride_length_s: 5 };

// Give Whisper examples of the competing sounds so it can still hear “only” and “Hulu”.
const example = " I only use Uuli. I watch Hulu. Uuli's app.";

export function withUuliHint(base: AutomaticSpeechRecognitionPipeline) {
  const prefix = base.tokenizer.encode(
    '<|startofprev|>' + example + '<|startoftranscript|><|notimestamps|>',
    { add_special_tokens: false }
  );
  // Share weights without changing the decoder used by other recordings. The pipeline
  // merges overlapping chunks, so remove the exact context tokens before each merge.
  const model: typeof base.model = Object.create(base.model);
  model.generate = async (options) => {
    const tokens = await base.model.generate({ ...options, decoder_input_ids: prefix });
    if (!(tokens instanceof Tensor) || prefix.some((id, i) => Number(tokens.data[i]) !== id))
      throw new Error('Whisper returned an unexpected context.');
    return tokens.slice(null, [prefix.length, tokens.dims[1]]);
  };
  return new AutomaticSpeechRecognitionPipeline({ ...base, model });
}

export type SpeechModel = {
  path: string;
  language?: string;
  engine: 'english' | 'whisper' | 'parakeet' | 'cohere' | 'cohere2';
};

async function load({ path, engine }: SpeechModel) {
  if (engine === 'cohere2') return loadCohere2(path);
  if (engine === 'parakeet') return loadParakeet(path);
  const base = await pipeline('automatic-speech-recognition', path, {
    local_files_only: true,
    dtype:
      engine === 'cohere'
        ? 'q4'
        : engine === 'whisper'
          ? 'q8'
          : { encoder_model: 'fp32', decoder_model_merged: 'q8' }
  });
  return {
    dispose: () => base.dispose(),
    async run(samples: Float32Array, hint: boolean, language = 'en') {
      const run = hint && engine === 'english' ? withUuliHint(base) : base;
      return (
        await run(
          samples,
          engine === 'cohere'
            ? { language }
            : engine === 'whisper'
              ? { ...chunks, language }
              : chunks
        )
      ).text.trim();
    }
  };
}

let fallback: Awaited<ReturnType<typeof load>> | undefined;
let active: { path: string; recognizer: Awaited<ReturnType<typeof load>> } | undefined;
let queue = Promise.resolve();

// A live preview and a final pass may overlap. Release old weights only between calls.
export function transcribeHere(model: SpeechModel, samples: Float32Array, hintUuli = false) {
  const work = queue.then(async () => {
    // Live previews and vocabulary checks share Base without evicting a larger model.
    if (model.engine === 'english') {
      fallback ??= await underLoadLock(() => load(model));
      return fallback.run(samples, hintUuli);
    }
    if (active?.path !== model.path) {
      const previous = active;
      active = undefined;
      await previous?.recognizer.dispose();
      active = { path: model.path, recognizer: await underLoadLock(() => load(model)) };
    }
    return active.recognizer.run(samples, hintUuli, model.language);
  });
  queue = work.then(
    () => {},
    () => {}
  );
  return work;
}
