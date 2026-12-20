// Production builds can prepare the same files from the pinned public revision.
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { splitWeights } from './split-weights.mjs';

const root = resolve(import.meta.dirname, '../dev-assets');
const download = process.argv[2] === '--fetch';
const source = download
  ? mkdtempSync(join(tmpdir(), 'uuli-decima-'))
  : process.argv[2] || join(root, 'source');
const output = join(root, 'decima');
const revision = 'a37e006fd4015c3c96176c341f3d6620f8a101f3';
const pins = {
  'encoder.onnx': '69d699ea1387346cb248dca90ed5f7f1e3818a49d1dcc13a58fcdabdb0a4e498',
  'scorer.onnx': 'e2bdf1e8104ff15e329e622b8ef91e3a1a91340e67fda1c4ccce88d21404cf99',
  'tokenizer.json': 'd941237f7b665542273cd22102ae14fdacf54d3aaf0bd45da55022c46b4cc006',
  'tokenizer_config.json': '1701c4a91d2c2001df059773bbe4294218be0bba7ac8be04359a440ba0975df8',
  'decima.json': 'f0c0210d6f9fb4d93ef1b428e2792d891b5a6720caaa0c765912dcdd437724b2',
  LICENSE: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
};
try {
  if (download) {
    const repo = 'amyrmahdy/decima-base-clean';
    const curl = [
      '--fail',
      '--silent',
      '--show-error',
      '--location',
      '--proto',
      '=https',
      '--retry-all-errors',
      '--retry',
      '3',
      '--max-time',
      '300'
    ];
    for (const name of Object.keys(pins)) {
      const path =
        name === 'LICENSE'
          ? name
          : 'onnx/int8/' + (name.startsWith('tokenizer') ? 'tokenizer/' : '') + name;
      execFileSync('curl', [
        ...curl,
        '-o',
        join(source, name),
        'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + path
      ]);
    }
  }
  for (const [file, hash] of Object.entries(pins)) {
    if (
      createHash('sha256')
        .update(readFileSync(join(source, file)))
        .digest('hex') !== hash
    )
      throw Error('Unexpected Decima input: ' + file);
  }
  mkdirSync(output, { recursive: true });
  for (const name of ['encoder.onnx', 'scorer.onnx']) {
    const path = join(output, name);
    copyFileSync(join(source, name), path);
    rmSync(path + '_data', { force: true });
    splitWeights(path);
  }
  for (const name of ['LICENSE', 'decima.json'])
    copyFileSync(join(source, name), join(output, name));
  writeFileSync(
    join(output, 'NOTICE'),
    `Decima Base Clean by @amyrmahdy, Apache-2.0
https://huggingface.co/amyrmahdy/decima-base-clean/tree/${revision}
Based on jhu-clsp/mmBERT-base (MIT). Uuli separated the ONNX weights
and compiled the tokenizer vocabulary and merge ranks for voice commands.
`
  );
  // Preserve BPE priority and token IDs without constructing 580k objects at startup.
  const {
    model: { vocab, merges }
  } = JSON.parse(readFileSync(join(source, 'tokenizer.json'), 'utf8'));
  const chars = new Uint32Array(0x110000);
  for (const [piece, id] of Object.entries(vocab))
    if ([...piece].length === 1) chars[piece.codePointAt(0)] = id;
  const pairs = merges.map(([a, b], rank) => [vocab[a], vocab[b], rank, vocab[a + b]]);
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  writeFileSync(join(output, 'chars.bin'), chars);
  writeFileSync(join(output, 'pairs.bin'), new Uint32Array(pairs.flat()));
} finally {
  if (download) rmSync(source, { recursive: true, force: true });
}
