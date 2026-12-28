// Optional development asset. Search never downloads weights.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const RANK_MODEL = 'reranker';
export const RANK_REVISION = '1427fd652930e4ba29e8149678df786c240d8825';
export const RANK_FILES = {
  'config.json': 'cc2cfe51aa3fd759d21d21acf5dfd6994aa67a3c9210636d22e143699d336c77',
  'tokenizer.json': '62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626',
  'tokenizer_config.json': 'e7fbfbfa6347b4e414c1cee50d142e2c2f9a895dad68b068ae83a8b564c3837e',
  'onnx/model_quantized.onnx': '1825907d6c1a9001ff78124780bbde20a614a8c3df3b63409cf3c72c6fe5c8b4'
};
export async function verifyRanker(assets: string) {
  for (const [file, digest] of Object.entries(RANK_FILES)) {
    const data = await readFile(join(assets, RANK_MODEL, file));
    if (createHash('sha256').update(data).digest('hex') !== digest)
      throw Error('Unexpected reranker asset');
  }
}
