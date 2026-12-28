// Developer-only provisioning. The app never calls this script.
import { mkdtemp, mkdir, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  RANK_FILES,
  RANK_MODEL,
  RANK_REVISION,
  verifyRanker
} from '../../packages/models/src/reranker.ts';
const root = process.argv[2];
if (!root) throw Error('Specify a development assets directory');
const target = join(root, RANK_MODEL);
if (existsSync(target)) await verifyRanker(root);
else {
  const staging = await mkdtemp(join(root, '.rank-'));
  try {
    const dir = join(staging, RANK_MODEL);
    await mkdir(join(dir, 'onnx'), { recursive: true });
    for (const local of Object.keys(RANK_FILES)) {
      const remote = local.replace('model_quantized', 'model_qint8_arm64');
      const url =
        'https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/resolve/' +
        RANK_REVISION +
        '/' +
        remote;
      execFileSync(
        '/usr/bin/curl',
        [
          '-q',
          '--proto',
          '=https',
          '--retry',
          '3',
          '--retry-all-errors',
          '-fsSL',
          url,
          '-o',
          join(dir, local)
        ],
        { stdio: 'inherit' }
      );
    }
    await verifyRanker(staging);
    await rename(dir, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
console.log('Verified', target);
