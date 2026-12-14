import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CohereAsrFeatureExtractor,
  CohereAsrProcessor,
  CohereAsrTokenizer
} from '@huggingface/transformers';
import { InferenceSession, Tensor } from 'onnxruntime-node';

// Transcribe 2 and Nano share a front end and tokenizer. The exported decoder
// takes the encoder's attention keys and values plus its own state from the last step.
export async function loadCohere2(dir: string) {
  const config = JSON.parse(await readFile(join(dir, 'processor_config.json'), 'utf8'));
  const extract = new CohereAsrFeatureExtractor(config.feature_extractor);
  const tokenizer = new CohereAsrTokenizer(
    JSON.parse(await readFile(join(dir, 'tokenizer.json'), 'utf8')),
    {}
  );
  const load = (file: string) => InferenceSession.create(join(dir, file), { intraOpNumThreads: 4 });
  const encoder = await load('encoder.onnx');
  const decoder = await load('decoder.onnx').catch(async (error) => {
    await encoder.release();
    throw error;
  });

  async function read(samples: Float32Array | Float64Array, language: string) {
    const { input_features } = await extract._call(samples);
    const features = new Tensor(
      'float32',
      input_features.data as Float32Array,
      input_features.dims
    );
    const { cross_k, cross_v } = await encoder.run({ features }, ['cross_k', 'cross_v']);
    const past: Record<string, Tensor> = {};
    for (const entry of decoder.inputMetadata) {
      if (!entry.isTensor || !entry.name.startsWith('past_')) continue;
      past[entry.name] = new Tensor(
        'float32',
        new Float32Array(0),
        entry.shape.map((n) => (typeof n === 'number' ? n : 0))
      );
    }
    let ids = tokenizer.convert_tokens_to_ids([
      '▁',
      '<|startofcontext|>',
      '<|startoftranscript|>',
      '<|pnc|>',
      '<|verbatim|>',
      '<|' + language + '|>'
    ]);
    const words: number[] = [];
    // The first step reads the prompt. Each later step adds one token.
    for (let length = ids.length; length < 512; length++) {
      const result = await decoder.run({
        input_ids: new Tensor('int64', ids.map(BigInt), [1, ids.length]),
        cross_k,
        cross_v,
        ...past,
        seqlens_k: new Tensor('int32', [length - 1], [1]),
        total_seq_len: new Tensor('int32', [length], [])
      });
      const scores = result.logits.data as Float32Array;
      let token = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[token]) token = i;
      if (token === 3) break;
      for (const key of Object.keys(past)) past[key] = result[key.replace('past_', 'present_')];
      words.push(token);
      ids = [token];
    }
    return words.length ? tokenizer.decode(words, { skip_special_tokens: true }).trim() : '';
  }
  return {
    dispose: () => Promise.all([encoder.release(), decoder.release()]),
    async run(samples: Float32Array, _hint: boolean, language = 'en') {
      const parts = [];
      for (const chunk of extract.split_audio(samples)) parts.push(await read(chunk, language));
      return CohereAsrProcessor.join_chunks(parts, language).trim();
    }
  };
}
