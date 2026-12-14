// The small models on a thread of their own: the reaction, moment and shared heads models, and
// Whisper. ONNX Runtime holds the thread it runs on until a call is done (and loading a model holds
// it longer), so on the server's thread every request would wait behind them. `index.ts` starts it
// and sends it one ask at a time.
import { parentPort, workerData } from 'node:worker_threads';
import { env } from '@huggingface/transformers';
import { lightenTokenizers } from './light.ts';
import { transcribeHere, type SpeechModel } from './whisper.ts';
import { runPairHere, type PairAsk } from './pair.ts';

type Ask =
  | { id: number; kind: 'pair'; ask: PairAsk }
  | {
      id: number;
      kind: 'transcribe';
      samples: Float32Array;
      model: SpeechModel;
      hintUuli: boolean;
    };

const { assets } = workerData as { assets: string };
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = assets + '/';
env.cacheDir = assets;
lightenTokenizers();

parentPort?.on('message', async (m: Ask) => {
  try {
    if (m.kind === 'pair') {
      const out = await runPairHere(m.ask);
      parentPort?.postMessage(
        { id: m.id, out },
        Object.values(out).map((a) => a.buffer as ArrayBuffer)
      );
      return;
    }
    const text = await transcribeHere(m.model, m.samples, m.hintUuli);
    parentPort?.postMessage({ id: m.id, text });
  } catch (e) {
    parentPort?.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
});
