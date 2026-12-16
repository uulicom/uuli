// Only the caller can act on this local, binary decision.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { underLoadLock } from './load-lock.ts';

export const decisionDir = join(import.meta.dirname, '../dev-assets/decima');
export const question = 'Is the user asking to open an app on their computer?';
export const choices = ['Yes', 'No'];

// Only for the pinned mmBERT tokenizer and plain commands. Each state has
// one newline between question and speech. The grammar excludes special tokens.
export function voiceTokenizer(dir: string) {
  const read = (name: string) => {
    const b = readFileSync(join(dir, name));
    return new Uint32Array(b.buffer, b.byteOffset, b.length / 4);
  };
  const chars = read('chars.bin'),
    pairs = read('pairs.bin');
  function pair(a: number, b: number) {
    let lo = 0,
      hi = pairs.length / 4;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1,
        i = mid * 4;
      const order = pairs[i] - a || pairs[i + 1] - b;
      if (!order) return i;
      if (order < 0) lo = mid + 1;
      else hi = mid;
    }
    return -1;
  }
  function piece(word: string) {
    const ids: number[] = [];
    for (const char of '▁' + word) {
      const id = chars[char.codePointAt(0)!];
      if (id) ids.push(id);
      else for (const byte of Buffer.from(char)) ids.push(217 + byte);
    }
    for (;;) {
      let best = Infinity,
        at = -1,
        merged = 0;
      for (let i = 0; i < ids.length - 1; i++) {
        const pos = pair(ids[i], ids[i + 1]);
        if (pos >= 0 && pairs[pos + 2] < best) {
          best = pairs[pos + 2];
          merged = pairs[pos + 3];
          at = i;
        }
      }
      if (at < 0) return ids;
      ids.splice(at, 2, merged);
    }
  }
  return (text: string) => {
    const ids = [2];
    for (const [i, line] of text.split('\n').entries()) {
      if (i) ids.push(chars[10]);
      for (const word of line.trim().split(/\s+/)) ids.push(...piece(word));
    }
    ids.push(1);
    return ids;
  };
}

export async function loadDecision(dir = decisionDir) {
  const tokenize = voiceTokenizer(dir);
  const { temperature } = JSON.parse(readFileSync(join(dir, 'decima.json'), 'utf8'));
  const session = (file: string) =>
    InferenceSession.create(join(dir, file), {
      executionProviders: ['cpu'],
      intraOpNumThreads: 4,
      interOpNumThreads: 1
    });
  const [encoder, scorer] = await underLoadLock(async () => [
    await session('encoder.onnx'),
    await session('scorer.onnx')
  ]);
  async function encode(lines: string[], limit: number) {
    const tokens = lines.map(tokenize),
      width = Math.max(...tokens.map((t) => t.length));
    if (width > limit) throw Error('Command too long');
    const tensor = (fn: (row: number[], i: number) => number) =>
      new Tensor(
        'int64',
        BigInt64Array.from(
          tokens.flatMap((row) => Array.from({ length: width }, (_, i) => BigInt(fn(row, i))))
        ),
        [lines.length, width]
      );
    const mask = tensor((row, i) => (i < row.length ? 1 : 0));
    const result = await encoder.run({
      input_ids: tensor((row, i) => row[i] ?? 0),
      attention_mask: mask
    });
    return { h: result[encoder.outputNames[0]], mask };
  }
  const options = await encode(
    choices.map((c) => question + ' ' + c),
    64
  );
  return async (words: string) => {
    const state = await encode([question + '\n' + words], 128);
    const out = await scorer.run({
      state_h: state.h,
      state_mask: state.mask,
      choice_h: options.h,
      choice_mask: options.mask
    });
    const logits = Array.from(
      out[scorer.outputNames[0]].data as Float32Array,
      (x) => x / temperature
    );
    if (logits.length !== choices.length || !logits.every(Number.isFinite))
      throw Error('Invalid decision');
    return 1 / logits.reduce((sum, x) => sum + Math.exp(x - logits[0]), 0);
  };
}
