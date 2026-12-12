// The small models on a thread of their own: the reaction, moment and shared heads models, and
// Whisper. ONNX Runtime holds the thread it runs on until a call is done (and loading a model holds
// it longer), so on the server's thread every request would wait behind them. `index.ts` starts it
// and sends it one ask at a time.
import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline } from '@huggingface/transformers';
import { lightenTokenizers } from './light.ts';
import { underLoadLock } from './load-lock.ts';
import { runPairHere, type PairAsk } from './pair.ts';

type Ask =
  | { id: number; kind: 'pair'; ask: PairAsk }
  | { id: number; kind: 'transcribe'; samples: Float32Array; model: string };

type Transcriber = (
  audio: Float32Array,
  opts?: Record<string, unknown>
) => Promise<{ text: string } | { text: string }[]>;

const { assets } = workerData as { assets: string };
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = assets + '/';
env.cacheDir = assets;
lightenTokenizers();

let transcriber: Promise<Transcriber> | null = null;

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
    transcriber ??= underLoadLock(() =>
      pipeline('automatic-speech-recognition', m.model, {
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }
      })
    ) as unknown as Promise<Transcriber>;
    const res = await (await transcriber)(m.samples, { chunk_length_s: 30, stride_length_s: 5 });
    const text = Array.isArray(res) ? res.map((r) => r.text).join(' ') : res.text;
    parentPort?.postMessage({ id: m.id, text });
  } catch (e) {
    parentPort?.postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
});
