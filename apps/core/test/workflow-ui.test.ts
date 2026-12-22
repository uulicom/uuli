import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hudRequest, reviewedMode, reviewLabel } from '../src/lib/chats/workflow-ui.ts';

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

test('a HUD request survives loading and opens once across polling and dismissal', () => {
  for (const key of ['review', 'switch']) {
    const consume = hudRequest();
    const route = new URL('https://example.invalid/agents?tab=activity&run=build&' + key + '=1');
    const ticket = { id: 'build', runstate: key === 'switch' ? 'paused_quota' : 'interrupted' };
    assert.equal(consume(route), undefined);
    assert.equal(consume(route, { ...ticket, private: true }), undefined);
    const clean = consume(route, ticket)!;
    assert.equal(clean.search, '?tab=activity&run=build');
    assert.equal(consume(route, { ...ticket }), undefined);
    assert.equal(consume(clean, { ...ticket }), undefined);
    assert.equal(consume(clean, { ...ticket, runstate: 'running' }), undefined);
    assert.equal(consume(route, ticket)?.href, clean.href);
  }
});
