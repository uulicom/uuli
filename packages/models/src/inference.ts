// Loaded in the local model process. The core imports this only if the process cannot start.
import { env, pipeline } from '@huggingface/transformers';
import { eachAlone } from './alone.ts';
import { letGoOfWordList, lightenTokenizers, mappedOptions } from './light.ts';
import { underLoadLock } from './load-lock.ts';
import { runPairHere, type PairAsk } from './pair.ts';

export type Input = { assets: string } & (
  | { kind: 'embed'; model: string; pooling: 'cls' | 'mean'; texts: string[] }
  | { kind: 'pair'; ask: PairAsk }
);

type FeatureExtractor = (
  texts: string[],
  opts: { pooling: 'cls' | 'mean'; normalize: boolean }
) => Promise<{ data: Float32Array; dims: number[] }>;

let active: { model: string; extractor: Promise<FeatureExtractor> } | undefined;

function extractor(model: string) {
  if (active?.model !== model) {
    const loading = underLoadLock(() =>
      pipeline('feature-extraction', model, {
        dtype: 'q8',
        ...mappedOptions(model)
      })
    ).then((fe) => {
      letGoOfWordList(fe.tokenizer);
      return fe;
    }) as unknown as Promise<FeatureExtractor>;
    active = { model, extractor: loading };
    // Share in-flight loads, but let a later request retry after a missing or repaired pack.
    void loading.catch(() => {
      if (active?.extractor === loading) active = undefined;
    });
  }
  return active.extractor;
}

export async function infer(input: Input) {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = input.assets + '/';
  env.cacheDir = input.assets;
  lightenTokenizers();
  if (input.kind === 'pair') return runPairHere(input.ask);
  return eachAlone(await extractor(input.model), input.texts, input.pooling);
}
