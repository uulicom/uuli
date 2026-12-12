// The reveal's one question: what the person types is kept as a care on any reveal, once.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerCare } from '../src/lib/reveal/answer-care.ts';

const choices = ['Getting more sleep', 'Seeing friends'];

test('typed words are kept on a reveal opened again', () => {
  assert.equal(
    answerCare('  I want my Sundays free ', { choices, first: false }),
    'I want my Sundays free'
  );
  assert.equal(answerCare('I want my Sundays free', { first: false }), 'I want my Sundays free');
});

test('a pick from the choices is kept only on the first reveal', () => {
  assert.equal(answerCare('Seeing friends', { choices, first: true }), 'Seeing friends');
  assert.equal(answerCare('Seeing friends', { choices, first: false }), null);
});

test('Yes and Not quite are never kept', () => {
  for (const first of [true, false]) {
    assert.equal(answerCare('Yes', { first }), null);
    assert.equal(answerCare('Not quite', { first }), null);
  }
});

test('words that are already a care are not kept twice', () => {
  const have = ['I want my Sundays free.', 'Seeing friends'];
  assert.equal(answerCare('i want my sundays free', { first: false, have }), null);
  assert.equal(answerCare('Seeing friends', { choices, first: true, have }), null);
  assert.equal(answerCare('', { first: true }), null);
});
