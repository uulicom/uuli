import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Guardrail, RawItem } from '@uuli/contract';
import { BUILTIN_GUARDRAILS, BodyIndex, decide, keywordPattern } from '../src/guard.ts';
import { fingerprint } from '../src/fingerprint.ts';

const doc = (body: string, extra: Partial<RawItem> = {}): RawItem => ({
  source: 'files',
  kind: 'doc',
  key: '~/Documents/notes.pdf',
  label: 'notes.pdf',
  text: 'A pdf document in Documents.',
  weight: 1,
  body,
  ...extra
});

const filler = (n: number) => 'the kiln glaze cone firing schedule '.repeat(Math.ceil(n / 35));

test('a short body is checked like a label: a written password hides it', () => {
  const search: RawItem = {
    ...doc('email password: potter17'),
    kind: 'search',
    source: 'browser'
  };
  assert.deepEqual(decide(search, BUILTIN_GUARDRAILS), {
    action: 'hide',
    category: 'credentials',
    guardrailId: 'builtin:credentials'
  });
  assert.equal(decide(doc('notes on glaze chemistry'), BUILTIN_GUARDRAILS).action, 'keep');
});

test('a credential value hides a body of any length', () => {
  const d = decide(
    doc(`${filler(3000)} the seed phrase: invented set of words`),
    BUILTIN_GUARDRAILS
  );
  assert.equal(d.action, 'hide');
  assert.equal(d.category, 'credentials');
  assert.equal(decide(doc(filler(3000)), BUILTIN_GUARDRAILS).action, 'keep');
});

test('a never_say match on a doc or search hides it; never_store still drops', () => {
  const sayRule = BUILTIN_GUARDRAILS.find((r) => r.category === 'credentials');
  assert.ok(sayRule);
  const storeRule: Guardrail = { ...sayRule, kind: 'never_store' };
  const item = doc('the wifi password is meadow32');
  assert.equal(decide(item, [sayRule]).action, 'hide');
  assert.equal(decide(item, [storeRule]).action, 'drop');
  assert.equal(decide(doc('a kiln for pots'), [sayRule]).action, 'keep');
});

test('BodyIndex agrees with keywordPattern on words, phrases, plurals and joins', () => {
  const text = 'My Bank_Statements, wells-fargo and a W2 form; syntax only. Kids at the .env file';
  const body = new BodyIndex(text);
  for (const k of [
    'bank statement',
    'wells fargo',
    'w2',
    'w-2',
    'kid',
    'tax',
    '.env',
    'kids',
    'hr'
  ])
    assert.equal(body.has(k), keywordPattern(k).test(text.toLowerCase()), k);
});

// The label and text count now as well (a renamed item is a change), so no item hashes as it did
// before bodies existed; what stays is that the body moves the fingerprint and nothing else does.
test('fingerprint follows the body of an item that has one', () => {
  const a = fingerprint(doc('first draft'));
  assert.notEqual(fingerprint(doc('second draft')), a);
  assert.equal(fingerprint(doc('first draft')), a);
});
