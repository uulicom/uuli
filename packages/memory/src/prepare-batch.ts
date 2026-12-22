// Pure CPU work only. The worker gets one batch, never a database handle or profile.
import { Worker, workerData, parentPort } from 'node:worker_threads';
import { join } from 'node:path';
import { vec } from './schema.ts';

type Batch = { vectors: number[][] } | { texts: string[] };
function prepare(batch: Batch) {
  return 'vectors' in batch
    ? batch.vectors.map(vec)
    : batch.texts.map((text) => text.replace(/\s+/g, ' ').trim());
}
if (parentPort && workerData?.kind === 'uuli-prepare-batch')
  parentPort.postMessage(prepare(workerData.batch));

export async function prepareBatch(batch: Batch) {
  const large = 'vectors' in batch ? batch.vectors.length >= 64 : batch.texts.length >= 128;
  if (!large) return prepare(batch);
  const file = join(
    import.meta.dirname,
    'prepare-batch.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js')
  );
  return new Promise<string[]>((resolve, reject) => {
    const worker = new Worker(file, {
      workerData: { kind: 'uuli-prepare-batch', batch },
      env: {},
      execArgv: []
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () =>
      reject(new Error('Index preparation stopped before returning a batch.'))
    );
  });
}
