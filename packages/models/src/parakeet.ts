import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InferenceSession, Tensor } from 'onnxruntime-node';

function best(scores: Float32Array, start: number, end: number) {
  let winner = start;
  for (let i = start + 1; i < end; i++) if (scores[i] > scores[winner]) winner = i;
  return winner;
}

// Bound encoder memory on long recordings. Cut at a quiet 20 ms window near 25 seconds.
export function* utterances(audio: Float32Array) {
  while (audio.length > 30 * 16000) {
    let cut = 25 * 16000,
      lowest = Infinity;
    for (let i = 23 * 16000; i < 27 * 16000; i += 320) {
      let energy = 0;
      for (let j = i; j < i + 320; j++) energy += audio[j] ** 2;
      if (energy < lowest) {
        cut = i + 160;
        lowest = energy;
      }
    }
    yield audio.subarray(0, cut);
    audio = audio.subarray(cut);
  }
  yield audio;
}

export async function loadParakeet(dir: string) {
  const vocab = (await readFile(join(dir, 'vocab.txt'), 'utf8'))
    .trimEnd()
    .split('\n')
    .map((line) => line.slice(0, line.lastIndexOf(' ')));
  const blank = vocab.indexOf('<blk>');
  if (blank < 1) throw new Error('Missing Parakeet blank token.');
  const sessions: InferenceSession[] = [];
  async function load(file: string) {
    // Avoid a second packed copy of the weights for a small cost per utterance.
    const session = await InferenceSession.create(join(dir, file), {
      intraOpNumThreads: 4,
      extra: { session: { disable_prepacking: '1' } }
    });
    sessions.push(session);
    return session;
  }
  const dispose = () => Promise.all(sessions.map((s) => s.release()));
  try {
    const prepare = await load('nemo128.onnx');
    const encode = await load('encoder-model.int8.onnx');
    const decode = await load('decoder_joint-model.int8.onnx');
    async function read(samples: Float32Array) {
      const { features, features_lens } = await prepare.run({
        waveforms: new Tensor('float32', samples, [1, samples.length]),
        waveforms_lens: new Tensor('int64', [BigInt(samples.length)], [1])
      });
      const { outputs, encoded_lengths } = await encode.run({
        audio_signal: features,
        length: features_lens
      });
      const [, width, stride] = outputs.dims;
      const frames = Number(encoded_lengths.data[0]);
      const frame = new Float32Array(width);
      const encoder_outputs = new Tensor('float32', frame, [1, width, 1]);
      const target_length = new Tensor('int32', [1], [1]);
      let h: Tensor = new Tensor('float32', new Float32Array(1280), [2, 1, 640]);
      let c: Tensor = h;
      let last = blank,
        repeated = 0,
        text = '';
      // TDT predicts a token and a frame advance. Only emitted tokens update decoder state.
      for (let t = 0; t < frames;) {
        for (let i = 0; i < width; i++) frame[i] = (outputs.data as Float32Array)[i * stride + t];
        const step = await decode.run({
          encoder_outputs,
          target_length,
          targets: new Tensor('int32', [last], [1, 1]),
          input_states_1: h,
          input_states_2: c
        });
        const scores = step.outputs.data as Float32Array;
        const token = best(scores, 0, blank + 1);
        const duration = best(scores, blank + 1, scores.length) - (blank + 1);
        if (token !== blank) {
          last = token;
          h = step.output_states_1;
          c = step.output_states_2;
          text += vocab[token];
        }
        if (duration || token === blank || ++repeated >= 10) {
          t += duration || 1;
          repeated = 0;
        }
      }
      return text
        .replace(/<\|[^|]*\|>/g, '')
        .replaceAll('▁', ' ')
        .trim();
    }
    return {
      dispose,
      async run(samples: Float32Array) {
        const parts = [];
        for (const audio of utterances(samples)) parts.push(await read(audio));
        return parts.join(' ').trim();
      }
    };
  } catch (e) {
    await dispose();
    throw e;
  }
}
