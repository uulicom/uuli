// One text, or a pair of texts, through one of Uuli's fine-tuned models (the reaction, moment and
// shared heads models): its outputs by name. The same code runs in the model process
// (`model-worker.ts`) and in the core if that process fails.
import { RANK_MODEL, verifyRanker } from './reranker.ts';
import { env, AutoModel } from '@huggingface/transformers';
import { mappedOptions, tokenizerFor } from './light.ts';
import { underLoadLock } from './load-lock.ts';

export interface PairAsk {
  /** The model's folder under the assets ("uuli/moments"). */
  model: string;
  /** The longest input the model reads, in tokens. */
  max: number;
  /** The first text of a pair, or null to read `second` alone. */
  first: string | null;
  second: string;
  /** Give the model only the token ids and the mask (the shared heads take no type ids). */
  idsOnly: boolean;
}

/** Each output's numbers, by the output's name. */
export type PairOut = Record<string, Float32Array>;

type Run = (inputs: unknown) => Promise<Record<string, { data: ArrayLike<number> }>>;
const models = new Map<string, Promise<Run>>();

let rankTokenizer: ReturnType<typeof tokenizerFor> | undefined;
function tokenizer(model: string) {
  if (model !== RANK_MODEL) return tokenizerFor(model);
  return (rankTokenizer ??= verifyRanker(env.localModelPath).then(() => tokenizerFor(model)));
}

/** Runs one ask on this thread. Each model loads once per thread. */
export async function runPairHere(ask: PairAsk): Promise<PairOut> {
  const tok = await tokenizer(ask.model);
  let model = models.get(ask.model);
  if (!model) {
    // One load at a time in the process (`load-lock.ts`).
    model = underLoadLock(() =>
      AutoModel.from_pretrained(ask.model, {
        dtype: 'q8',
        ...mappedOptions(ask.model)
      })
    ) as unknown as Promise<Run>;
    models.set(ask.model, model);
  }
  const run = await model;
  const shape = { padding: true, truncation: true, max_length: ask.max };
  const enc =
    ask.first === null
      ? tok([ask.second], shape)
      : tok([ask.first], { ...shape, text_pair: [ask.second] });
  const out = await run(
    ask.idsOnly ? { input_ids: enc.input_ids, attention_mask: enc.attention_mask } : enc
  );
  // Copies of their own, so they can move to another thread without copying again.
  return Object.fromEntries(
    Object.entries(out).map(([name, t]) => [name, Float32Array.from(t.data)])
  );
}
