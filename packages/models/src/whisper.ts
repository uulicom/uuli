import {
  AutomaticSpeechRecognitionPipeline,
  env,
  pipeline,
  Tensor
} from '@huggingface/transformers';
import { loadCohere2 } from './cohere.ts';
import { lightenTokenizers } from './light.ts';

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

export async function loadSpeechPipeline({ path, engine }: SpeechModel) {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  lightenTokenizers();
  if (engine === 'cohere2') return loadCohere2(path);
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
