import assert from 'node:assert/strict';
import test from 'node:test';
import { workToStop } from '../src/lib/chats/delete-work.ts';
import type { PullStatus } from '../src/lib/chats/pull-status.ts';

const chats = { thinking: { a: true, done: false }, active: { b: null } };
const approvals = [{ chat: 'a' }, { chat: 'c' }];
const job = (state: PullStatus['state']): PullStatus => ({
  state,
  number: 1,
  repo: 'example/sample',
  sha: 'abc',
  base: 'main',
  branch: 'test',
  merge: false,
  until: 1
});

test('idle chats, kept folder contents and completed PRs get the standard confirmation', () => {
  for (const ids of [[], ['done']]) {
    assert.equal(workToStop(ids, chats, approvals, { done: job('merged') }), null);
  }
});
test('each active chat counts once across answers, approvals and PR monitoring', () => {
  const work = workToStop(['a', 'b', 'c', 'done', 'a'], chats, approvals, {
    a: job('waiting')
  });
  assert.equal(work?.title, '3 of 4 selected chats have active work.');
  assert.equal(work?.monitoring, true);
  assert.equal(work?.answering, true);
});
test('a PR watch can outlive its answer', () => {
  const work = workToStop(['done'], chats, approvals, { done: job('monitoring') });
  assert.equal(work?.answering, false);
  assert.equal(work?.monitoring, true);
  assert.equal(
    workToStop(['done', 'c'], chats, approvals, {})?.title,
    '1 of 2 selected chats has active work.'
  );
});
