// Exercise the real model loader from multiple threads sharing one ONNX load lock.
import { parentPort, workerData } from 'node:worker_threads';
import { infer, type Input } from '../src/inference.ts';

parentPort?.on('message', async (request: Input) => {
  try {
    await infer({ ...request, assets: workerData.assets });
    parentPort?.postMessage({});
  } catch (error) {
    parentPort?.postMessage({ error: String(error) });
  }
});
