// The reaction, moment and shared heads models run off the main thread.
import { parentPort, workerData } from 'node:worker_threads';
import { env } from '@huggingface/transformers';
import { lightenTokenizers } from './light.ts';
import { runPairHere, type PairAsk } from './pair.ts';

type Ask = { id: number; kind: 'pair'; ask: PairAsk };

const { assets } = workerData as { assets: string };
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = assets + '/';
env.cacheDir = assets;
lightenTokenizers();

parentPort?.on('message', async (m: Ask) => {
  try {
    const out = await runPairHere(m.ask);
    parentPort?.postMessage(
      { id: m.id, out },
      Object.values(out).map((a) => a.buffer as ArrayBuffer)
    );
  } catch (e) {
    parentPort?.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
});
