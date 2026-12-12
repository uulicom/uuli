// Guarding plain text with no scanned item: a calendar title, a window title, a
// message. Every phrase below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RawItem } from '@uuli/contract';
import { BUILTIN_GUARDRAILS, decide, decideText, rulesFor } from '../src/index.ts';

const message = (text: string): RawItem => ({
  source: 'messages',
  kind: 'message',
  key: 'line',
  label: 'line',
  text,
  weight: 1
});

test('text is guarded the way a fake item was', () => {
  const text = 'the wifi password is taped under the router';
  const decision = decideText({ text }, BUILTIN_GUARDRAILS);
  assert.deepEqual(decision, {
    action: 'hide',
    category: 'credentials',
    guardrailId: 'builtin:credentials'
  });
  assert.deepEqual(decision, decide(message(text), BUILTIN_GUARDRAILS));

  const rules = [...BUILTIN_GUARDRAILS, ...rulesFor('scan', [])];
  assert.equal(decideText({ text: 'notes', handles: ['Vault passwords'] }, rules).action, 'drop');
});

test('a never-store match drops text even after a never-say match', () => {
  const rules = [...BUILTIN_GUARDRAILS, ...rulesFor('scan', [])];
  assert.deepEqual(decideText({ text: 'my api key is in the notes' }, rules), {
    action: 'drop',
    category: 'credentials',
    guardrailId: 'builtin:credentials'
  });
});

test('text no rule matches is kept', () => {
  assert.deepEqual(decideText({ text: 'send the deck', handles: ['Marco'] }, BUILTIN_GUARDRAILS), {
    action: 'keep'
  });
});
