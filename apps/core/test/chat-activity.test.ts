import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activityLabel,
  chatStatus,
  elapsed,
  atChatTail,
  unseenPosts
} from '../src/lib/chats/activity.ts';
import type { Line } from '../src/lib/chats/thread.ts';

test('approval takes precedence, and finished work clears on reading', () => {
  const line: Line = {
    id: '1',
    role: 'uuli',
    text: 'Done',
    trail: { ms: 3200, steps: [], summary: '' }
  };
  assert.equal(chatStatus(true, true, false)?.group, 'Needs you');
  assert.equal(chatStatus(true, false, false, [], true)?.label, 'Review needed');
  assert.equal(chatStatus(true, false, true, [line])?.group, 'Running');
  assert.equal(chatStatus(false, false, true, [line])?.duration, 3200);
  assert.equal(chatStatus(false, false, false, [line]), undefined);
  line.failed = true;
  assert.equal(chatStatus(false, false, true, [line])?.group, 'Needs you');
  line.trail!.signIn = { cli: 'codex' };
  assert.equal(chatStatus(false, false, true, [line])?.label, 'Sign in');
  line.trail!.stopped = true;
  assert.equal(chatStatus(false, false, true, [line])?.label, 'Stopped');
});
test('the clock measures total runtime independently from the last activity', () => {
  const status = chatStatus(true, false, false)!;
  const active = { started: 10, last: 1000, updates: 2 };
  assert.match(activityLabel(status, active, 1500), /Running.*2 updates/);
  assert.equal(activityLabel(status, active, 61000), 'Quiet');
  assert.equal(elapsed(-100), '0:00');
  assert.equal(elapsed(65000), '1:05');
  assert.equal(elapsed(3661000), '1:01:01');
});

test('a follow-up stays between updates during a restart and after reloading', async () => {
  const { threadLines, sentTime } = await import('../src/lib/chats/thread.ts');
  const first: Line = { role: 'you', id: 'one', text: 'Check the kiln.' };
  const follow: Line = {
    role: 'you',
    id: 'two',
    text: 'And the shed.',
    created_at: new Date(4000).toISOString(),
    trail: { steps: [], summary: '', ms: 0, sentAt: 3000 }
  };
  const earlier = {
    provider: 'codex' as const,
    id: 'a',
    after: first.id,
    at: 1000,
    sentAt: 2000,
    text: 'The kiln is ready.'
  };
  const later = {
    ...earlier,
    id: 'b',
    at: 4000,
    sentAt: 5000,
    after: follow.id,
    text: 'The shed needs a key.'
  };
  const live = [earlier, later];
  const order = [first.text, earlier.text, follow.text, later.text];
  assert.equal(sentTime(follow), 3000);
  const render = () => threadLines([first, follow], live).map((l) => l.text);
  assert.deepEqual(render(), order);
  const trail = { steps: [], summary: '', ms: 5000 };
  first.trail = { ...trail, posts: [earlier] };
  follow.trail = { ...follow.trail!, posts: [later] };
  assert.deepEqual(render(), order);
  const answer: Line = {
    role: 'uuli',
    id: 'answer',
    text: 'All done.',
    created_at: new Date(6000).toISOString(),
    trail: { ...trail, postIds: ['a', 'b'] }
  };
  assert.deepEqual(
    threadLines([first, follow, answer]).map((l) => l.text),
    [...order, answer.text]
  );
  delete first.trail.posts;
  delete follow.trail.posts;
  answer.trail = {
    ...trail,
    updates: live.map(({ provider, at, text }) => ({ provider, at, text }))
  };
  assert.deepEqual(
    threadLines([first, follow, answer]).map((l) => l.text),
    [...order, answer.text]
  );
});

test('read updates stay read across completion and reset for a new run', () => {
  const status = chatStatus(true, false, false)!;
  const active = { started: 10, last: 1000, updates: 2 };
  const seen = { started: 10, count: 2, last: 'post-b' };
  assert.equal(activityLabel(status, active, 1500, seen), 'Running');
  assert.equal(activityLabel(status, { ...active, updates: 3 }, 1500, seen), 'Running · 1 update');
  assert.equal(
    activityLabel(status, { ...active, started: 20 }, 1500, seen),
    'Running · 2 updates'
  );
  assert.deepEqual(unseenPosts(['post-a', 'post-b'], seen), []);
  assert.deepEqual(unseenPosts(['post-a', 'post-b', 'post-c'], seen), ['post-c']);
  assert.deepEqual(unseenPosts(['post-d'], seen), ['post-d']);
  assert.equal(atChatTail({ scrollHeight: 800, scrollTop: 300, clientHeight: 400 }), false);
  assert.equal(atChatTail({ scrollHeight: 800, scrollTop: 399.5, clientHeight: 400 }), true);
});

test('file cards and pending approvals stay between the same updates across handoff and reload', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const { threadLines } = await import('../src/lib/chats/thread.ts');
  const { PERMIT_WAIT_MS } = await import('../src/lib/permits/types.ts');
  const at = (time: number) => new Date(time).toISOString();
  const first: Line = { id: 'q', role: 'you', text: 'Write a plan', created_at: at(100) };
  const more: Line = { id: 'more', role: 'you', text: 'Add a map', created_at: at(500) };
  const post = (after: string, id: string, sentAt: number) => ({
    id,
    after,
    provider: 'codex' as const,
    sentAt,
    at: sentAt - 100,
    text: id
  });
  const before = post('q', 'before', 200);
  const after = post('more', 'after', 600);
  const file = {
    id: 'f',
    mode: 'ask' as const,
    code: 'review1',
    at: at(300),
    message: null,
    items: []
  };
  const other = { ...file, id: 'g', at: at(550) };
  const permit = {
    id: 'p',
    code: 'once',
    chat: 'demo',
    where: 'A chat',
    server: 'test',
    tool: 'read',
    fields: [],
    until: 400 + PERMIT_WAIT_MS
  };
  const rows = threadLines([first, more], [before, after]);
  const ids = (entries: { id: string }[]) => entries.map((r) => r.id);
  assert.deepEqual(ids(withCards(rows.slice(0, 2), [file])), ['q', 'post-before', 'change-f']);
  const order = ['q', 'post-before', 'change-f', 'permit-p', 'more', 'change-g', 'post-after'];
  assert.deepEqual(ids(withCards(rows, [other, { ...file, code: 'review2' }], [permit])), order);
  const trail = { steps: [], summary: '', ms: 700 };
  first.trail = { ...trail, posts: [before] };
  more.trail = { ...trail, posts: [after] };
  const answer: Line = {
    role: 'uuli',
    id: 'done',
    text: 'Ready',
    created_at: at(800),
    sets: [file, other].map((s) => ({ ...s, code: undefined, message: 'done' }))
  };
  const history = threadLines([first, more, answer]);
  const expected = [...order.filter((id) => id !== 'permit-p'), 'done'];
  const transition = withCards(history, [file, other]);
  assert.deepEqual(ids(transition), expected);
  assert.ok(
    'change' in transition[2] &&
      transition[2].change.message === 'done' &&
      !transition[2].change.code
  );
  assert.deepEqual(ids(withCards(history)), expected);
  const next: Line = { ...first, id: 'next', trail: null, created_at: at(900) };
  assert.deepEqual(ids(withCards([...history, next], [{ ...file, id: 'new', at: '' }])), [
    ...expected,
    'next',
    'change-new'
  ]);
});

test('explicit work blockers survive reload, while a live approval takes priority', () => {
  assert.equal(chatStatus(true, false, false, [], false, true)?.group, 'Needs you');
  assert.equal(chatStatus(true, true, false, [], false, true)?.label, 'Approval needed');
  assert.equal(
    chatStatus(false, false, true, [{ role: 'uuli', trail: { blocked: true } } as Line])?.label,
    'Blocked'
  );
});

test('follow-up confirmations stay with the sender live and after reopening', async () => {
  const { followUpReceipts, FOLLOW_UP } = await import('../src/lib/chats/thread.ts');
  const trail = { steps: [], ms: 0, summary: '' };
  const first: Line = { id: 'q', role: 'you', text: 'Create a file' };
  const next: Line = { id: 'f', role: 'you', text: 'Verify it', trail: { ...trail, sentAt: 200 } };
  const followUps = [{ line: 'f', delivery: 'sent' as const }];
  const done: Line = { id: 'a', role: 'uuli', text: 'Done', trail: { ...trail, followUps } };
  assert.equal(followUpReceipts([first, next], followUps).delivery.get('f'), 'sent');
  assert.equal(followUpReceipts([first, next, done]).delivery.get('f'), 'sent');
  done.trail = { ...trail, decisions: ['Allowed commands', FOLLOW_UP.sent] };
  const old = followUpReceipts([first, next, done]);
  assert.equal(old.delivery.get('f'), 'sent');
  assert.deepEqual(old.decisions.get('a'), ['Allowed commands']);
  assert.equal(followUpReceipts([first, next, { ...next, id: 'other' }, done]).decisions.size, 0);
});
