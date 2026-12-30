import { env, pipeline } from '@huggingface/transformers';
import {
  lightenTokenizers,
  mappedOptions,
  letGoOfWordList
} from '../../packages/models/src/light.ts';
import { eachAlone } from '../../packages/models/src/alone.ts';
import { embedderSpec } from '@uuli/models/scale';
import { resolve, join } from 'node:path';
import { existsSync, writeFileSync, renameSync } from 'node:fs';
import { record } from './corpus.mjs';
env.allowRemoteModels = false;
env.localModelPath = resolve('packages/models/assets') + '/';
lightenTokenizers();
const spec = embedderSpec();
if (spec.name !== 'multilingual-e5-small') throw Error('Select multilingual-e5-small');
const fe = await pipeline('feature-extraction', spec.model, {
  dtype: 'q8',
  ...mappedOptions(spec.model),
  session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 }
});
letGoOfWordList(fe.tokenizer);
const [dir, worker, stride, max] = process.argv.slice(2);
for (let block = +worker; block < +max; block += +stride) {
  const path = join(dir, block + '.f32');
  if (existsSync(path)) continue;
  const started = Date.now(),
    vectors = new Float32Array(10000 * 384);
  for (let k = 0; k < 10000; k += 100) {
    const texts = Array.from(
      { length: 100 },
      (_, j) => spec.passage + record(block * 10000 + k + j)
    );
    const { data } = await eachAlone(fe, texts, spec.pooling);
    vectors.set(data, k * 384);
  }
  writeFileSync(path + '.tmp', vectors);
  renameSync(path + '.tmp', path);
  console.log(new Date().toISOString(), block, (Date.now() - started) / 1000);
}
