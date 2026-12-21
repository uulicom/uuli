import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RawItem } from '@uuli/contract';
import { BUILTIN_GUARDRAILS, decide } from '../src/guard.ts';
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

test('text in searches stays intact', () => {
  const search: RawItem = {
    ...doc('email password: potter17'),
    kind: 'search',
    source: 'browser'
  };
  assert.equal(decide(search, BUILTIN_GUARDRAILS).action, 'keep');
  assert.equal(decide(doc('notes on glaze chemistry'), BUILTIN_GUARDRAILS).action, 'keep');
});

test('long bodies retain key phrases', () => {
  const d = decide(
    doc(`${filler(3000)} the seed phrase: invented set of words`),
    BUILTIN_GUARDRAILS
  );
  assert.equal(d.action, 'keep');
  assert.equal(decide(doc(filler(3000)), BUILTIN_GUARDRAILS).action, 'keep');
});

// The label and text count now as well (a renamed item is a change), so no item hashes as it did
// before bodies existed; what stays is that the body moves the fingerprint and nothing else does.
test('fingerprint follows the body of an item that has one', () => {
  const a = fingerprint(doc('first draft'));
  assert.notEqual(fingerprint(doc('second draft')), a);
  assert.equal(fingerprint(doc('first draft')), a);
});
