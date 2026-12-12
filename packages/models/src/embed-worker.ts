// The embedding model on a thread of its own. A batch holds the thread it runs on until it is
// done, so on the server's own thread every request would wait behind it. Here it holds only this
// thread. `index.ts` starts it and sends it one batch at a time; each text is run alone.
import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline } from '@huggingface/transformers';
import { eachAlone } from './alone.ts';
import { letGoOfWordList, lightenTokenizers, mappedOptions } from './light.ts';
import { underLoadLock } from './load-lock.ts';

interface Ask {
  id: number;
  texts: string[];
}

type FeatureExtractor = (
  texts: string[],
  opts: { pooling: 'cls' | 'mean'; normalize: boolean }
) => Promise<{ data: Float32Array; dims: number[] }>;

const { assets, model, pooling } = workerData as {
  assets: string;
  model: string;
  pooling: 'cls' | 'mean';
};
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = assets + '/';
env.cacheDir = assets;

// The same lighter loading as the server's thread (`light.ts`): the same numbers, less memory.
lightenTokenizers();
// One load at a time in the process (`load-lock.ts`).
const extractor = underLoadLock(() =>
  pipeline('feature-extraction', model, {
    dtype: 'q8',
    ...mappedOptions(model)
  })
).then((fe) => {
  letGoOfWordList(fe.tokenizer);
  return fe;
}) as unknown as Promise<FeatureExtractor>;

parentPort?.on('message', async ({ id, texts }: Ask) => {
  try {
    const run = await extractor;
    const res = await eachAlone(run, texts, pooling);
    // A copy of its own, so its buffer can move to the server's thread without copying again.
    const data = new Float32Array(res.data);
    parentPort?.postMessage({ id, data, dims: res.dims }, [data.buffer]);
  } catch (e) {
    parentPort?.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});
