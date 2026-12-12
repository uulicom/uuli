// The lighter tokenizer (src/light.ts) must give exactly the tokens the stock one gives. A small
// invented Unigram vocabulary, so the test needs no model weights.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XLMRobertaTokenizer } from '@huggingface/transformers';
import { lightenTokenizers } from '../src/light.ts';

const PIECES = [
  '▁',
  'a',
  'b',
  'c',
  'd',
  'e',
  'o',
  'r',
  's',
  't',
  '日',
  '本',
  '語',
  'é',
  '▁ba',
  '▁cat',
  'cat',
  'ats',
  'ab',
  'abc',
  'oo',
  '▁do',
  'dog',
  '日本',
  '本語',
  'ést'
];
const json = () => ({
  normalizer: null,
  pre_tokenizer: { type: 'Metaspace', replacement: '▁', prepend_scheme: 'always' },
  post_processor: null,
  decoder: null,
  added_tokens: [],
  model: {
    type: 'Unigram',
    unk_id: 0,
    vocab: [['<unk>', 0], ...PIECES.map((p, i): [string, number] => [p, -1 - (i % 7) * 0.5])]
  }
});
const TEXTS = ['abc cat', 'dog dogs', 'cats abcabc', '日本語', 'éstoo', 'xyz q', 'ba bab'];
const ids = (t: XLMRobertaTokenizer) => TEXTS.map((x) => t.encode(x).join(','));

test('the lighter tokenizer gives the same tokens, and one made before the swap still works', () => {
  const before = new XLMRobertaTokenizer(json(), {});
  const stock = ids(before);
  lightenTokenizers();
  const light = new XLMRobertaTokenizer(json(), {});
  assert.deepEqual(ids(light), stock);
  assert.deepEqual(ids(before), stock);
  const trie = (light as unknown as { _tokenizer: { model: { trie: { words?: Set<string> } } } })
    ._tokenizer.model.trie;
  assert.ok(trie.words instanceof Set, 'the light tokenizer keeps a set, not a tree');
});
