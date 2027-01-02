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
  assert.equal(chatStatus(true, 'question', false)?.label, 'Question');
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
  assert.equal(threadLines([first, follow], live)[1].post?.answer, undefined);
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
  assert.equal(threadLines([first, follow, answer])[1].post?.answer, answer.id);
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
  assert.equal(threadLines([first, follow, answer])[1].post?.answer, answer.id);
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
    created: 400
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

test('late reviews stay between updates through approval and history reload', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const { threadLines } = await import('../src/lib/chats/thread.ts');
  const at = (ms: number) => new Date(ms).toISOString();
  const question: Line = { id: 'q', role: 'you', text: 'Add tests', created_at: at(100) };
  const updates = [300, 500].map((sentAt) => ({
    id: String(sentAt),
    provider: 'codex' as const,
    after: 'q',
    sentAt,
    at: sentAt - 100,
    text: 'Update'
  }));
  const file = (id: string, time: number) => ({
    id,
    at: at(time),
    state: 'waiting' as const,
    kind: 'create' as const,
    why: 'Review new files',
    shown: id,
    added: 1,
    removed: 0,
    diff: []
  });
  const cmd = {
    ...file('command', 200),
    kind: 'command' as const,
    state: 'applied' as const,
    why: undefined
  };
  const set = {
    id: 's',
    mode: 'session' as const,
    at: at(150),
    message: null,
    items: [cmd, file('a', 400), file('b', 600)]
  };
  const live = withCards(threadLines([question], updates), [set]);
  assert.deepEqual(
    live.map((r) => r.id),
    ['q', 'change-s', 'post-300', 'change-s-a', 'post-500', 'change-s-b']
  );
  assert.ok('change' in live[3] && live[3].change.partial && live[3].change.items.length === 1);
  const answer: Line = {
    id: 'done',
    role: 'uuli',
    text: 'Done',
    created_at: at(700),
    sets: [{ ...set, message: 'done', items: set.items.map((i) => ({ ...i, state: 'applied' })) }]
  };
  question.trail = { steps: [], summary: '', ms: 600, posts: updates };
  assert.deepEqual(
    withCards(threadLines([question, answer]), [set]).map((r) => r.id),
    [...live.map((r) => r.id), 'done']
  );
});

test('command history keeps its place on both sides of an edit', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const cmd = {
    id: 'first',
    kind: 'command' as const,
    state: 'applied' as const,
    code: 1,
    changed: [],
    added: 0,
    removed: 0,
    shown: 'Project',
    diff: []
  };
  const edit = { ...cmd, kind: 'edit' as const, id: 'edit', code: undefined };
  const set = {
    id: 'steps',
    mode: 'session' as const,
    message: null,
    at: new Date(400).toISOString(),
    items: [cmd, edit, { ...cmd, id: 'last' }]
  };
  const cards = withCards([], [set]);
  assert.deepEqual(
    cards.map((c) => c.id),
    ['change-steps', 'change-steps-edit', 'change-steps-last']
  );
  assert.ok(cards.every((c) => 'change' in c && c.change.partial));
});

test('receipts keep their place through simultaneous posts, handoff and reload', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const { threadLines } = await import('../src/lib/chats/thread.ts');
  const trail = { steps: [], summary: '', ms: 7000 };
  const q: Line = { id: 'q', role: 'you', text: 'Check', created_at: new Date(100).toISOString() };
  const decisions = [1, 2, 3, 6].map((seq) => ({
    id: 'd' + seq,
    text: 'Allowed',
    seq,
    at: seq === 6 ? 6000 : 1000
  }));
  const updates = [4, 5].map((seq) => ({
    id: String(seq),
    text: 'Update',
    seq,
    at: seq === 4 ? 900 : 4900,
    sentAt: seq === 4 ? 1000 : 5000,
    provider: 'codex' as const,
    after: q.id
  }));
  const answer: Line = {
    id: 'a',
    role: 'uuli',
    text: 'Done',
    created_at: new Date(7100).toISOString(),
    trail: { ...trail, decisions: [...decisions, 'Legacy'] }
  };
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
  const expected = [
    'q',
    'decision-d1',
    'decision-d2',
    'decision-d3',
    'post-4',
    'post-5',
    'decision-d6'
  ];
  assert.deepEqual(ids(withCards(threadLines([q], updates), [], [], decisions)), expected);
  q.trail = { ...trail, posts: updates };
  assert.deepEqual(ids(withCards(threadLines([q], updates), [], [], decisions)), expected);
  assert.deepEqual(ids(withCards(threadLines([q, answer], updates), [], [], decisions)), [
    ...expected,
    'a'
  ]);
  assert.deepEqual(ids(withCards(threadLines([q, answer]))), [...expected, 'a']);
  const followUps = [{ line: 'q', at: 2000, seq: 7, delivery: 'sent' as const }];
  q.trail.cardActions = [{ key: 'save', text: 'Saved', at: 3000 }];
  const mixed = [...expected.slice(0, 5), 'delivery-q', 'action-q:save', ...expected.slice(5)];
  assert.deepEqual(ids(withCards(threadLines([q]), [], [], decisions, followUps)), mixed);
  answer.trail!.followUps = followUps;
  assert.deepEqual(ids(withCards(threadLines([q, answer]))), [...mixed, 'a']);
});

test('a click after a reply stays before the next request', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const answer: Line = {
    id: 'a',
    role: 'uuli',
    text: 'Done',
    created_at: new Date(1000).toISOString(),
    trail: {
      steps: [],
      summary: '',
      ms: 100,
      cardActions: [{ key: 'save', text: 'Saved', at: 1500 }]
    }
  };
  const q: Line = {
    id: 'q',
    role: 'you',
    text: 'Continue',
    created_at: new Date(2000).toISOString()
  };
  assert.deepEqual(
    withCards([answer, q]).map((r) => r.id),
    ['a', 'action-a:save', 'q']
  );
});

test('watch links stay at launch across polling, replies and a reopened parent chat', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const run: import('../src/lib/chats/sidebar-runs.ts').SidebarRun = {
    id: 'team',
    parent: 'parent',
    folder: null,
    title: 'Garden plan',
    started: 1500,
    idx: 0,
    stages: [],
    runstate: 'running',
    status: 'running'
  };
  const message = (id: string, role: Line['role'], at: number): Line => ({
    id,
    role,
    text: id,
    created_at: new Date(at).toISOString()
  });
  const rows = [message('prompt', 'you', 1000), message('response', 'uuli', 2000)];
  const timeline = (runs: (typeof run)[]) => withCards(rows, [], [], [], [], runs);
  assert.deepEqual(
    withCards([], [], [], [], [], [run]).map((item) => item.id),
    ['watch-team']
  );
  assert.deepEqual(
    timeline([run]).map((item) => item.id),
    ['prompt', 'watch-team', 'response']
  );
  rows.push(message('follow-up', 'you', 3000));
  const next = { ...run, id: 'other', started: 2500 };
  const paused = { ...run, runstate: 'interrupted' as const };
  const items = timeline([next, paused]);
  assert.deepEqual(
    items.map((item) => item.id),
    ['prompt', 'watch-team', 'response', 'watch-other', 'follow-up']
  );
  assert.ok('workflow' in items[1] && items[1].workflow === paused);
  assert.deepEqual(timeline([paused, next]), items);
  for (const runstate of ['completed', 'failed', 'cancelled'] as const)
    assert.deepEqual(
      timeline([{ ...run, runstate }, next]).map((item) => item.id),
      ['prompt', 'response', 'watch-other', 'follow-up']
    );
});

test('screenshots stay between updates through more captures, handoff and reload', async () => {
  const { withCards } = await import('../src/lib/chats/timeline.ts');
  const { threadLines } = await import('../src/lib/chats/thread.ts');
  const q: Line = {
    id: 'q',
    role: 'you',
    text: 'Preview',
    created_at: new Date(100).toISOString()
  };
  const updates = [1, 3, 5].map((seq) => ({
    id: String(seq),
    after: q.id,
    seq,
    at: 100,
    sentAt: 200,
    provider: 'codex' as const,
    text: String(seq)
  }));
  const images = [2, 4].map((seq) => ({
    id: String(seq),
    mime: 'image/png' as const,
    position: { at: 200, seq }
  }));
  const live = (lines: Line[], n: number) =>
    withCards(
      threadLines(lines, updates.slice(0, n + 1)),
      [],
      [],
      [],
      [],
      [],
      images.slice(0, n)
    ).map((row) => row.id);
  const expected = ['q', 'post-1', 'image-2', 'post-3', 'image-4', 'post-5'];
  assert.deepEqual(live([q], 1), expected.slice(0, 4));
  assert.deepEqual(live([q], 2), expected);
  const trail = { steps: [], summary: '', ms: 200 };
  q.trail = { ...trail, posts: updates };
  const answer: Line = {
    id: 'a',
    role: 'uuli',
    text: 'Done',
    trail: { ...trail, images: [...images, { id: 'old', mime: 'image/png' }] }
  };
  assert.deepEqual(live([q, answer], 2), [...expected, 'a']);
  assert.deepEqual(
    withCards(threadLines([q, answer])).map((row) => row.id),
    [...expected, 'a']
  );
});
