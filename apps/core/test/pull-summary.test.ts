import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pullSummary, pullIcon, pullTone, mergedPull } from '../src/lib/chats/pull-summary.ts';
import { pullLabels, type PullState } from '../src/lib/chats/pull-status.ts';

test('review is green, merged is purple, failed CI still flags a merged PR', () => {
  for (const state of Object.keys(pullLabels) as PullState[]) {
    assert.equal(mergedPull(state), pullLabels[state].startsWith('Merged'));
    if (mergedPull(state) && state !== 'ciFailed') {
      assert.equal(pullIcon(state), 'merge');
      assert.equal(pullTone(state), 'text-accent-label');
    }
  }
  assert.equal(pullTone('created'), 'text-status-success-label');
  assert.equal(pullTone('ciFailed'), 'text-status-danger-label');
});
test('only visible family links count, once per repository and PR with matching revisions', () => {
  const link = {
    repo: 'sample/fruit',
    number: 1,
    sha: 'a',
    kind: 'published' as const,
    title: 'Peach',
    state: 'merged' as const
  };
  const job = {
    ...link,
    branch: 'feature',
    base: 'main',
    merge: false,
    until: 0,
    state: 'failed' as const
  };
  const summary = pullSummary(
    'chat',
    ['child'],
    {
      servers: [],
      links: {
        chat: [link],
        child: [link, { ...link, repo: 'sample/trees' }],
        other: [{ ...link, number: 3 }]
      },
      plans: {
        chat: [
          { title: 'Peach', state: 'building' },
          { title: 'Pear', state: 'queued' }
        ]
      }
    },
    { chat: { ...job, sha: 'old' }, child: { ...job, repo: 'sample/trees' } }
  );
  assert.equal(summary.total, 3);
  assert.equal(summary.failed, 1);
  assert.equal(summary.merged, 1);
  assert.deepEqual(
    summary.rows.map((r) => r.label),
    ['Merged', 'Failed', 'Waiting']
  );
});

test('progress counts builds and current checks once, excluding snapshots and idle reviews', () => {
  const job = {
    repo: 'sample/fruit',
    number: 1,
    sha: 'a',
    branch: 'pear',
    base: 'main',
    merge: false,
    until: Date.now() + 60000,
    state: 'waiting' as const
  };
  const resources = {
    servers: [],
    plans: {
      chat: [
        { title: 'Pear', state: 'building' as const },
        { title: 'Plum', state: 'queued' as const }
      ]
    },
    links: { chat: [{ ...job, kind: 'published' as const, number: 2 }] }
  };
  for (const state of [
    'waiting',
    'confirming',
    'created',
    'green',
    'merged',
    'failed',
    'stopped'
  ] as const) {
    const current = { ...job, state };
    const summary = pullSummary('chat', ['child'], resources, { chat: current, child: current });
    assert.equal(summary.inProgress, state === 'waiting' || state === 'confirming' ? 2 : 1);
  }
  assert.equal(pullSummary('chat', [], { ...resources, plans: {} }, {}).inProgress, 0);
});
