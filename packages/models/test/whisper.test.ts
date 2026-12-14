import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutomaticSpeechRecognitionPipeline, Tensor } from '@huggingface/transformers';
import { withUuliHint } from '../src/whisper.ts';

test('the spelling hint is removed from each chunk without changing the ordinary decoder', async () => {
  const prefix = [100, 200, 300];
  const recorded: (number[] | undefined)[] = [];
  const base = {
    tokenizer: {
      encode: (text: string) => {
        assert.match(text, /^<\|startofprev\|>.*Uuli.*<\|startoftranscript\|><\|notimestamps\|>$/);
        return prefix;
      }
    },
    model: {
      generate: async ({ decoder_input_ids }: { decoder_input_ids?: number[] }) => {
        recorded.push(decoder_input_ids);
        const ids = [...(decoder_input_ids ?? []), 200, 400];
        return new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]);
      }
    }
  } as unknown as AutomaticSpeechRecognitionPipeline;
  const hinted = withUuliHint(base);
  for (const run of [hinted, base, hinted]) {
    const result = await run.model.generate({});
    assert.ok(result instanceof Tensor);
    assert.deepEqual(result.tolist(), [[200n, 400n]]);
  }
  assert.deepEqual(recorded, [prefix, undefined, prefix]);
  base.model.generate = async () => new Tensor('int64', BigInt64Array.from([1n, 2n]), [1, 2]);
  await assert.rejects(hinted.model.generate({}), /unexpected context/);
});
