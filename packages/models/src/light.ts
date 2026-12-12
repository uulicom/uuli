// Loading the multilingual models in less memory (tools/multilingual/ram.md). Each
// saving leaves every number the models give exactly as it was:
// - The tokenizer. transformers.js builds a letter-by-letter tree of every word piece to find the
//   pieces a text starts with; for multilingual-e5's 250,000 pieces that tree is about 150 MB of
//   JavaScript objects. A set of the pieces finds the same ones (each piece is at most `longest`
//   letters) in about a tenth of that. The tokens were checked identical on 53,449 texts in eight
//   languages. The raw word list from tokenizer.json is let go once read.
// - One tokenizer for every model in a process that uses the same one (`tokenizerFor`).
// - Weights mapped from disk. A model whose weights are in a file of their own beside it
//   (`model_quantized.onnx_data`, written by tools/multilingual/export.py and
//   scripts/split-weights.mjs) is handed to ONNX Runtime by path (`mappedOptions`): the 250,000-row
//   word table is read from disk a row at a time instead of copied whole into memory.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AutoTokenizer, XLMRobertaTokenizer, env } from '@huggingface/transformers';

interface PieceSearch {
  words?: Set<string>;
  longest?: number;
  extend(words: Iterable<string>): void;
  common_prefix_search(chars: string[], start?: number): Generator<string>;
}

let lightened = false;

/** Swaps the tokenizer's tree of pieces for a set, in this thread's copy of transformers.js. */
export function lightenTokenizers(): void {
  if (lightened) return;
  lightened = true;
  // The tree's class is not exported: a one-piece tokenizer hands over its prototype.
  const stub = new XLMRobertaTokenizer(
    {
      normalizer: null,
      pre_tokenizer: null,
      post_processor: null,
      decoder: null,
      added_tokens: [],
      model: { type: 'Unigram', unk_id: 0, vocab: [['<unk>', 0]] }
    },
    {}
  ) as unknown as { _tokenizer: { model: { trie?: PieceSearch } } };
  const proto = stub._tokenizer.model.trie && Object.getPrototypeOf(stub._tokenizer.model.trie);
  if (!proto || typeof proto.common_prefix_search !== 'function') return;
  // A tokenizer made before this swap keeps its tree and the tree's own search.
  const treeSearch = proto.common_prefix_search as PieceSearch['common_prefix_search'];
  proto.extend = function (this: PieceSearch, words: Iterable<string>) {
    this.words ??= new Set();
    let longest = this.longest ?? 0;
    for (const w of words) {
      this.words.add(w);
      longest = Math.max(longest, [...w].length);
    }
    this.longest = longest;
  };
  // Every piece `chars` starts with at `start`, shortest first, as the tree gave them.
  proto.common_prefix_search = function* (this: PieceSearch, chars: string[], start = 0) {
    if (!this.words) {
      yield* treeSearch.call(this, chars, start);
      return;
    }
    const end = Math.min(chars.length, start + (this.longest ?? 0));
    let piece = '';
    for (let i = start; i < end; i++) {
      piece += chars[i];
      if (this.words.has(piece)) yield piece;
    }
  };
}

type Tokenizer = Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
const tokenizers = new Map<string, Promise<Tokenizer>>();

/**
 * The tokenizer of a model folder under the assets, one per distinct tokenizer.json in this thread:
 * two models fine-tuned from the same base share it.
 */
export function tokenizerFor(model: string): Promise<Tokenizer> {
  lightenTokenizers();
  const file = join(env.localModelPath, model, 'tokenizer.json');
  const key = existsSync(file)
    ? createHash('sha1').update(readFileSync(file)).digest('hex')
    : `model:${model}`;
  let tok = tokenizers.get(key);
  if (!tok) {
    tok = AutoTokenizer.from_pretrained(model).then((t) => {
      letGoOfWordList(t);
      return t;
    });
    tokenizers.set(key, tok);
  }
  return tok;
}

/** Drops the raw word list a Unigram tokenizer keeps from tokenizer.json; nothing reads it again. */
export function letGoOfWordList(tok: unknown): void {
  const json = (tok as { _tokenizerJSON?: { model?: { type?: string; vocab?: unknown } } })
    ._tokenizerJSON;
  if (json?.model?.type === 'Unigram' && Array.isArray(json.model.vocab)) json.model.vocab = [];
}

/** Options that hand ONNX Runtime the weights file by path, when the model has one. */
export function mappedOptions(model: string): { use_external_data_format?: boolean } {
  const data = join(env.localModelPath, model, 'onnx', 'model_quantized.onnx_data');
  return existsSync(data) ? { use_external_data_format: true } : {};
}

/** Forgets the shared tokenizers, when the models in use change. */
export function forgetTokenizers(): void {
  tokenizers.clear();
}
