import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityTarget, hudChat, hudCounts, reviewsIn } from '../src/lib/chats/hud.ts';
import type { Line } from '../src/lib/chats/thread.ts';
import type { WorkSet } from '../src/lib/chats/work.svelte.ts';

const line: Line = { id: 'm', role: 'uuli', text: 'fictional private text' };
const active = { started: 10, last: 20, updates: 3 };
test('count decisions separately from waiting chats and keep blocked and finished distinct', () => {
  const rows = [
    hudChat('one', 'One', true, false)!,
    hudChat('two', 'Two', true, false, [], { ...active, blocked: true })!,
    hudChat('three', 'Three', false, true, [line])!,
    hudChat('four', 'Four', true, false)!,
    hudChat('five', 'Five', true, false, [], {
      ...active,
      review: true,
      workApproval: 'start',
      fileReviews: 2
    })!
  ];
  assert.equal(hudChat('read', 'Done', false, false, [line]), undefined);
  const asks = [{ chat: 'one' }, { chat: 'one' }, { chat: 'unknown' }, { chat: null }];
  assert.deepEqual(hudCounts(rows, asks), {
    running: 1,
    waiting: 3,
    blocked: 1,
    finished: 1,
    decisions: 8
  });
  assert.deepEqual(hudCounts(rows, []), {
    running: 2,
    waiting: 1,
    blocked: 1,
    finished: 1,
    decisions: 4
  });
  assert.ok(!JSON.stringify(rows).includes(line.text));
});
test('only outstanding actions, once each, survive a file handoff', () => {
  const file = {
    id: 'a',
    kind: 'create',
    shown: 'a',
    state: 'waiting',
    added: 1,
    removed: 0,
    diff: []
  } as const;
  const set = {
    id: 'f',
    code: 'fictional',
    mode: 'session',
    at: '',
    message: null,
    items: [
      { ...file, diff: [] },
      { ...file, id: 'b', diff: [] },
      { ...file, id: 'c', diff: [], state: 'applied' }
    ]
  } satisfies WorkSet;
  const lines = [
    {
      ...line,
      sets: [set],
      noted: [
        { id: 'n', text: 'hello', waiting: true },
        { id: 'done', text: 'ok' }
      ]
    }
  ];
  const list = reviewsIn(lines, [set]);
  assert.equal(list.count, 3);
  assert.deepEqual(
    list.files.map((s) => s.items.map((item) => item.id)),
    [['a'], ['b']]
  );
  const row = hudChat('a', 'Private chat', false, false, lines)!;
  assert.equal(row.reviews, 3);
  assert.equal(row.status, 'waiting');
  assert.ok(!JSON.stringify(row).includes('fictional'));
  assert.equal(reviewsIn([], [{ ...set, asks: [{ path: 'x', shown: 'x' }] }]).count, 1);
});

test('the main window only accepts known workflow destinations from the HUD', () => {
  const id = '12345678-1234-1234-1234-123456789012';
  assert.equal(activityTarget('review-run:' + id), '/agents?tab=activity&run=' + id + '&review=1');
  assert.equal(activityTarget('review-run:' + id + '&folder=unexpected'), undefined);
  assert.equal(activityTarget('activity'), '/agents?tab=activity');
  assert.equal(activityTarget('activity:' + id), '/agents?tab=activity&run=' + id);
  for (const target of [
    'review',
    'permit-42',
    undefined,
    'activity:https://example.org',
    'activity:' + id + '&folder=unexpected'
  ])
    assert.equal(activityTarget(target), undefined);
});

test('a read sign-in failure stays actionable without exposing the notice or prompt', () => {
  const trail = {
    steps: [],
    summary: '',
    ms: 10,
    signIn: { cli: 'claude' as const, id: 'private-login' }
  };
  const failure = { ...line, failed: true, trail };
  const row = hudChat('a', 'Draft', false, false, [failure])!;
  assert.equal(row.blocker?.title, 'Sign in to Claude');
  assert.equal(hudCounts([row], []).decisions, 1);
  assert.equal(hudCounts([row], [{ chat: 'a' }]).decisions, 1);
  assert.doesNotMatch(JSON.stringify(row), /private-login|fictional private text/);
  assert.equal(hudChat('a', 'Draft', true, false, [failure])?.blocker, undefined);
  assert.equal(hudChat('a', 'Draft', false, false, [failure, line]), undefined);
  assert.equal(
    hudChat('a', 'Draft', false, false, [{ ...failure, trail: { ...trail, stopped: true } }]),
    undefined
  );
});
test('alerts distinguish separate failures, quota limits and PR blockers', () => {
  const failed = {
    ...line,
    failed: true,
    trail: { steps: [], summary: '', ms: 5, claudeStop: 'limit' as const }
  };
  const first = hudChat('a', 'Draft', false, false, [failed])!;
  assert.match(first.blocker!.title, /usage limit/);
  assert.notEqual(
    first.blocker!.key,
    hudChat('a', 'Draft', false, false, [{ ...failed, id: 'new' }])?.blocker?.key
  );
  assert.equal(
    hudChat('a', 'Draft', false, false, [], null, false, 'failed')?.blocker?.title,
    'Checks failed'
  );
  assert.equal(hudChat('a', 'Draft', false, false, [failed], null, true)?.blocker, undefined);
});
