// Which rules each guard purpose checks. Every rule below is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Guardrail } from '@uuli/contract';
import { decideText, rulesFor } from '../src/index.ts';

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
test('saved topics and historical credential switches do not filter text', () => {
  for (const purpose of ['scan', 'day', 'say', 'writing', 'organize'] as const) {
    for (const enabled of [true, false]) {
      const rules = rulesFor(purpose, [...STORED, switched('credentials', enabled)]);
      assert.deepEqual(rules, []);
      assert.equal(decideText({ text: 'my api key is in the notes' }, rules).action, 'keep');
    }
  }
});
