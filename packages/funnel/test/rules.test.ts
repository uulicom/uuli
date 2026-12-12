// Which rules each guard purpose checks. Every rule below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Guardrail } from '@uuli/contract';
import { decideText, rulesFor, type GuardPurpose } from '../src/index.ts';

const own = (id: string, kind: Guardrail['kind'], phrase: string, enabled = true): Guardrail => ({
  id,
  kind,
  phrase,
  builtin: false,
  enabled
});

/** A built-in's saved switch. */
const switched = (category: Guardrail['category'], enabled: boolean): Guardrail => ({
  id: `builtin:${category}`,
  kind: 'never_say',
  phrase: '',
  category,
  builtin: true,
  enabled
});

/**
 * Health switched on, money switched off, the rest never touched (off, but for secrets), and two
 * of the user's rules on and one off. None of it reaches a guard call but the secrets check.
 */
const STORED: Guardrail[] = [
  switched('money', false),
  switched('health', true),
  own('own:a', 'never_store', 'secret project'),
  own('own:b', 'never_say', 'lisbon'),
  own('own:c', 'never_store', 'old rule', false)
];

/**
 * Each purpose checks only the secrets check, whatever else is saved: the user's rules and the
 * topics they switched on are applied by their AI, never matched here.
 */
const EXPECTED: Record<GuardPurpose, string[]> = {
  scan: ['builtin:credentials:never_store'],
  day: ['builtin:credentials:never_store'],
  say: ['builtin:credentials:never_say'],
  writing: ['builtin:credentials:never_store'],
  organize: ['builtin:credentials:never_say']
};

test('each guard purpose checks only the secrets check', () => {
  for (const purpose of Object.keys(EXPECTED) as GuardPurpose[]) {
    const rules = rulesFor(purpose, STORED);
    assert.deepEqual(
      rules.map((r) => `${r.id}:${r.kind}`),
      EXPECTED[purpose],
      purpose
    );
    assert.ok(
      rules.every((r) => r.enabled),
      `${purpose}: every rule handed to the guard is on`
    );
  }
});

test('a topic switched on is not matched here, and the secrets check stays on whatever is saved', () => {
  const ids = (stored: Guardrail[]) => rulesFor('say', stored).map((r) => r.id);
  assert.deepEqual(ids([]), ['builtin:credentials']);
  assert.deepEqual(ids([switched('children', true)]), ['builtin:credentials']);
  assert.deepEqual(ids([switched('credentials', false)]), ['builtin:credentials']);
  assert.deepEqual(ids([switched('credentials', true)]), ['builtin:credentials']);
  assert.equal(
    decideText({ text: 'the nurse review is Thursday' }, rulesFor('say', STORED)).action,
    'keep'
  );
  assert.equal(
    decideText({ text: 'my api key is in the notes' }, rulesFor('say', [])).action,
    'hide'
  );
});

test('every purpose keeps the secrets check even when the user switched it off', () => {
  const credentialsOff = switched('credentials', false);
  for (const purpose of Object.keys(EXPECTED) as GuardPurpose[]) {
    const rules = rulesFor(purpose, [credentialsOff]);
    assert.deepEqual(
      rules.map((r) => r.id),
      ['builtin:credentials'],
      purpose
    );
    assert.ok(
      rules.every((r) => r.enabled),
      purpose
    );
  }
});
