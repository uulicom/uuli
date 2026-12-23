#!/usr/bin/env node
// Fetches the local models once, into packages/models/assets, so the app
// can bundle them and never download anything at run time. Run before a build:
//   npm run fetch -w @uuli/models
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, pipeline } from '@huggingface/transformers';
import { modelFiles, splitWeights } from './split-weights.mjs';

const assets =
  process.argv[2] === '--staging'
    ? process.argv[3]
    : join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');
mkdirSync(assets, { recursive: true });
env.allowRemoteModels = !process.argv.includes('--offline');
env.cacheDir = assets;
env.localModelPath = assets + '/';

console.log('Fetching the embedding model (bge-small-en-v1.5, q8)...');
const fe = await pipeline('feature-extraction', 'Xenova/bge-small-en-v1.5', { dtype: 'q8' });
const v = await fe(['hello'], { pooling: 'cls', normalize: true });
console.log(`  ok: ${v.dims.join(' x ')}`);

// The multilingual model (2026-12-04, docs/decisions/2026-12-04_uuli-reads-every-language.md):
// about 100 languages, the same 384 numbers. Fetched beside the English one, which stays so Uuli
// can go back to it.
console.log('Fetching the multilingual embedding model (multilingual-e5-small, q8)...');
const me = await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8' });
const mv = await me(['query: hello'], { pooling: 'mean', normalize: true });
console.log(`  ok: ${mv.dims.join(' x ')}`);

console.log('Fetching Whisper (whisper-base.en)...');
const asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base.en', {
  dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }
});
const out = await asr(new Float32Array(16000), {});
console.log(`  ok: "${out.text ?? ''}"`);
// Each embedding model's weights in a file of their own, mapped from disk at run time instead of
// copied into memory (src/light.ts): the same numbers, about 250 MB less RAM for e5.
for (const f of modelFiles(assets)) if (splitWeights(f)) console.log(`  weights beside ${f}`);
console.log(`Models are in ${assets}`);
