import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activityTarget,
  hudChat,
  hudCounts,
  reviewsIn,
  workerRound,
  hudLines
} from '../src/lib/chats/hud.ts';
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
test('only outstanding actions, once each, survive a file handoff', async () => {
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
  const { withCards } = await import('#lib/chats/timeline.ts');
  const permit = {
    id: 'files-f',
    chat: 'a',
    created: 1,
    local: { fileReview: set }
  } as unknown as import('#lib/permits/types.ts').PermitAsk;
  const entries = withCards([], [set], [permit]);
  assert.equal(entries.length, 1);
  const worker = hudChat('a', 'Worker', false, false, [{ ...line, sets: [set] }], undefined, true)!;
  assert.equal(hudCounts([worker], [permit]).decisions, 1);
  const list = reviewsIn(lines, [set]);
  assert.equal(list.count, 3);
  assert.deepEqual(
    list.files.map((s) => s.items.map((item) => item.id)),
    [['a'], ['b']]
  );
  const row = hudChat('a', 'Private chat', false, false, lines)!;
  assert.equal(row.reviews, 3);
  const brief = (taskId: string): Line => ({
    ...line,
    trail: {
      steps: [],
      summary: '',
      ms: 0,
      handoff: {
        direction: 'incoming',
        runId: 'run',
        taskId,
        stageId: 'stage',
        stageName: 'Build',
        attempt: 1,
        toAgent: { id: 'a', name: 'Builder', icon: '' }
      }
    }
  });
  assert.equal(reviewsIn(hudLines([brief('1'), ...lines, brief('1')], 'open')).count, 2);
  assert.equal(reviewsIn(hudLines([brief('1'), ...lines, brief('2')], 'open')).count, 0);
  assert.equal(
    hudChat('a', 'Builder', false, false, lines, undefined, false, undefined, 'closed'),
    undefined
  );
  assert.equal(
    hudChat('a', 'Builder', false, false, lines, undefined, false, undefined, 'open')?.reviews,
    3
  );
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

test('a completed worker stops asking while a sibling or a new direct reply can still need input', () => {
  const run = {
    runstate: 'running' as const,
    stages: [
      {
        name: 'Work',
        agent: 'a',
        children: ['a', 'b'],
        attempts: [
          { taskId: '1', attempt: 1, child: 'a', agent: 'a', status: 'completed' as const },
          { taskId: '2', attempt: 1, child: 'b', agent: 'b', status: 'waiting_user' as const }
        ]
      }
    ]
  };
  const old = { ...line, noted: [{ id: 'n', text: 'old', waiting: true }] };
  const closed = workerRound('a', run);
  const open = workerRound('b', run);
  assert.equal(closed, 'closed');
  assert.equal(open, 'open');
  assert.equal(
    hudChat('a', 'A', false, false, [old], undefined, false, undefined, closed),
    undefined
  );
  assert.equal(
    hudChat('a', 'A', false, true, [old], undefined, false, undefined, closed)?.status,
    'finished'
  );
  assert.equal(
    hudChat('b', 'B', false, false, [old], undefined, false, undefined, open)?.reviews,
    1
  );
  assert.equal(workerRound('b', { ...run, runstate: 'cancelled' }), 'closed');
  assert.equal(reviewsIn(hudLines([old, { ...line, role: 'you' }, old], closed)).count, 1);
  assert.equal(
    reviewsIn(
      hudLines(
        [old, { ...line, trail: { internalPrompt: true, steps: [], ms: 0, summary: '' } }, old],
        open
      )
    ).count,
    1
  );
});
