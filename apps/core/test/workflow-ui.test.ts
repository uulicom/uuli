import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewedMode, reviewLabel } from '../src/lib/chats/workflow-ui.ts';

test('stage preferences require agreement and an approved folder for faster modes', () => {
  for (const grant of [true, false]) {
    assert.equal(reviewedMode(['auto'], grant), grant ? 'auto' : 'ask');
    assert.equal(reviewedMode(['auto', 'ask'], grant), 'plan');
    assert.equal(reviewedMode(['plan', 'plan'], grant), 'plan');
    assert.equal(reviewedMode(['ask', 'plan'], grant), 'plan');
    assert.equal(reviewedMode(['ask'], grant), 'ask');
    for (const mode of ['edits', 'approve'] as const)
      assert.equal(reviewedMode([mode], grant), grant ? mode : 'ask');
  }
});
test('only offer decisions after a run pauses', () => {
  for (const state of ['running', 'queued', 'aligning', 'waiting_orchestrator'])
    assert.equal(reviewLabel(state), '');
  assert.equal(reviewLabel('waiting_gate'), 'Review step');
  assert.equal(reviewLabel('waiting_alignment'), 'Review & align');
  assert.equal(reviewLabel('needs_user'), 'Give guidance');
  assert.equal(reviewLabel('paused_quota'), 'Review quota');
});
