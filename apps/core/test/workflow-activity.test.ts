import assert from 'node:assert/strict';
import { test } from 'node:test';
import { teamFeed, splitUpdate, teamMentions } from '../src/lib/chats/team-feed.ts';
import {
  actionLabel,
  ticketLabel,
  activityGroups,
  replyLabel,
  reviewChanges,
  type Details,
  type Ticket
} from '../src/lib/chats/workflow-activity.ts';

function task(id: string, runstate: string, status = runstate): Ticket {
  return {
    id,
    parent: 'plan-' + id,
    child: 'worker-' + id,
    managed: true,
    built: true,
    task: id + '-review',
    version: 3,
    title: 'Task ' + id,
    idx: 1,
    chain: ['Build', 'Review'],
    stage: 'Review',
    runstate,
    status,
    goal: 'Read the code',
    private: false,
    alert: false,
    cli: 'codex',
    tokens: '120',
    started: '2026-01-01T10:00:00Z'
  };
}

test('Activity counts the final gate and questions separately from completed runs', () => {
  const pending = new Set(['worker-peer']);
  const runs = [
    task('plan', 'waiting_alignment'),
    task('a', 'running'),
    task('question', 'running', 'waiting_user'),
    task('peer', 'running'),
    task('finish', 'waiting_gate', 'completed'),
    task('done', 'completed'),
    task('stop', 'cancelled'),
    task('retry', 'interrupted'),
    task('quota', 'paused_quota'),
    task('queue', 'running', 'queued'),
    task('error', 'failed')
  ];
  const groups = activityGroups(runs, pending);
  assert.deepEqual(
    groups.waiting.map((t) => actionLabel(t, pending)),
    [
      'Review plan',
      'Review in chat',
      'Review in chat',
      'Review task',
      'Review paused work',
      'Review quota'
    ]
  );
  assert.deepEqual(
    groups.completed.map((t) => t.id),
    ['done']
  );
  assert.deepEqual(
    groups.running.map((t) => t.id),
    ['a', 'queue']
  );
  assert.deepEqual(
    groups.stopped.map((t) => t.id),
    ['stop', 'error']
  );
});
test('settled workers leave a running team in progress while the parent decides what comes next', () => {
  const failed = task('interrupted-worker', 'running', 'failed');
  const done = task('done-worker', 'running', 'completed');
  const cancelled = task('cancelled-worker', 'running', 'cancelled');
  const active = task('other-worker', 'running', 'failed');
  active.pathStates = ['failed', 'running'];
  const stopped = task('stopped-team', 'failed', 'failed');
  const groups = activityGroups([failed, done, cancelled, active, stopped], new Set());
  assert.deepEqual(groups.running.map(ticketLabel), [
    'Needs attention',
    'Waiting for Uuli',
    'Waiting for Uuli',
    'Running'
  ]);
  assert.deepEqual(groups.stopped.map(ticketLabel), ['Failed']);
  assert.equal(ticketLabel({ ...failed, pathStates: ['failed', 'queued'] }), 'Waiting');
});

test('Private tasks only point to chat, including at the final gate', () => {
  const t = task('x', 'waiting_gate', 'completed');
  assert.equal(actionLabel({ ...t, private: true }, new Set()), 'Open chat');
  assert.equal(actionLabel({ ...t, idx: 0 }, new Set()), 'Review step');
  assert.equal(actionLabel(t, new Set([t.child])), 'Review in chat');
});
test('Settled blockers use workflow guidance, live questions use chat', () => {
  const t = task('a', 'needs_user', 'waiting_user');
  assert.equal(actionLabel(t, new Set()), 'Give guidance');
  assert.equal(actionLabel({ ...t, runstate: 'running' }, new Set()), 'Review in chat');
});

test('an initiative counts each run exactly once even with two review workers', async () => {
  const { initiatives } = await import('../src/lib/chats/workflow-activity.ts');
  const a = { ...task('a', 'running'), initiative: 'x', role: 'review' };
  const [g] = initiatives([
    a,
    { ...a, task: 'other' },
    { ...task('b', 'waiting_gate', 'completed'), initiative: 'x' }
  ]);
  assert.equal(g.tokens, 240);
  assert.equal(g.summary, '2 parallel branches · 1 in review · 1 ready');
});

test('review replies name the workers who will rerun and the step', () => {
  const scout = {
    ...task('a', 'needs_user', 'waiting_user'),
    specialist: 'Scout',
    stage: 'Scout',
    role: 'review'
  };
  assert.equal(replyLabel(scout, [scout]), 'Reply to Scout (re-runs review)');
  const peers = [
    scout,
    { ...scout, specialist: 'Lark' },
    { ...scout, specialist: 'Ember', status: 'completed' },
    { ...scout, specialist: 'Oak', id: 'other' }
  ];
  assert.equal(replyLabel(scout, peers), 'Reply to Scout and Lark (re-runs review)');
});

test('the builder card uses only blockers from the current review and the latest builder', () => {
  const ticket = {
    ...task('a', 'needs_user', 'waiting_user'),
    role: 'review',
    idx: 2,
    chain: ['Build', 'Fix', 'Review']
  };
  const stage = (id: string, role: 'build' | 'review') => ({
    id,
    name: id,
    role,
    interaction: 'autonomous' as const,
    goal: '',
    parallelism: 'single' as const,
    workspace: { mode: 'new_worktree' as const },
    gate: 'pause' as const,
    briefTemplate: ''
  });
  const finding = (summary: string) => ({
    summary,
    severity: 'blocking' as const,
    id: summary,
    raisedBy: ['agent-review']
  });
  const payload = {
    stage: 'Review',
    attempt: 2,
    agreed: [
      finding('Check file size'),
      { ...finding('Already corrected'), resolution: { status: 'fixed' as const } }
    ],
    single: [finding('Add alt text')],
    suggestions: [{ ...finding('Use a tint'), severity: 'suggestion' as const }]
  };
  const details: Details = {
    version: ticket.version,
    profiles: [],
    linked: false,
    previews: [],
    stages: [stage('Build', 'build'), stage('Fix', 'build'), stage('Review', 'review')],
    steps: [
      { stage: 'Build', agent: 'early', specialist: 'Ash', attempt: 1, tokens: 0, ms: 0 },
      { stage: 'Fix', agent: 'builder', specialist: 'Byte', attempt: 1, tokens: 0, ms: 0 },
      {
        stage: 'Review',
        task: ticket.task,
        agent: 'agent-review',
        specialist: 'Scout',
        attempt: 2,
        tokens: 0,
        ms: 0
      }
    ],
    events: [
      { kind: 'review', payload: { ...payload, agreed: [finding('Obsolete')] } },
      { kind: 'review', payload }
    ]
  };
  for (const runstate of ['needs_user', 'waiting_gate']) {
    assert.deepEqual(reviewChanges({ ...ticket, runstate }, details), {
      builder: 'Byte',
      blockers: [
        { summary: 'Check file size', reviewers: 'Scout' },
        { summary: 'Add alt text', reviewers: 'Scout' }
      ]
    });
  }
  for (const change of [
    { private: true },
    { built: false },
    { role: 'verify' },
    { runstate: 'running' },
    { version: ticket.version + 1 }
  ]) {
    assert.equal(reviewChanges({ ...ticket, ...change }, details), undefined);
  }
  for (const change of [{ stage: 'Other' }, { attempt: 1 }, { agreed: [], single: [] }]) {
    assert.equal(
      reviewChanges(ticket, {
        ...details,
        events: [{ kind: 'review', payload: { ...payload, ...change } }]
      }),
      undefined
    );
  }
  assert.equal(
    reviewChanges(ticket, {
      ...details,
      events: [{ kind: 'review', payload: { ...payload, attempt: undefined } }]
    })?.blockers.length,
    2
  );
});

test('Team chat shows actual replies, handoffs and applied changes in delivery order', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 1, 2, 10, minute)).toISOString();
  const change = {
    id: 'join',
    who: 'Uuli',
    summary: 'Added design review',
    reason: 'Check contrast',
    at: at(3)
  };
  const step = {
    agent: 'member',
    attempt: 1,
    ms: 0,
    tokens: 0,
    status: 'completed',
    started: at(0)
  };
  const feed = teamFeed(
    {
      events: [
        {
          id: 'update',
          kind: 'team_update',
          payload: { from: 'right', message: 'Checking the contrast.' },
          at: at(4)
        },
        {
          id: 'ask',
          kind: 'team_message',
          payload: { from: 'left', to: 'right', text: 'Can you check the labels?' },
          at: at(1)
        },
        {
          id: 'hidden',
          kind: 'proposal',
          payload: { from: 'left', text: 'Internal instructions' },
          at: at(1)
        }
      ],
      changes: [
        { ...change, outcome: 'applied' },
        { ...change, id: 'no', outcome: 'declined' }
      ]
    },
    [
      { ...step, taskId: 'first', stage: 'left', finished: at(5) },
      { ...step, taskId: 'other', stage: 'right', finished: at(2) },
      { ...step, taskId: 'later', stage: 'checks', status: 'queued' }
    ]
  );
  assert.deepEqual(
    feed.map((item) => item.id),
    ['event-ask', 'task-other', 'change-join', 'event-update', 'task-first']
  );
  assert.equal(feed[0].kind === 'note' && feed[0].to, 'right');
});

test('The timeline keeps the lead readable and tucks long reports into the full handoff', () => {
  assert.deepEqual(splitUpdate('The review passed.'), {
    preview: 'The review passed.',
    more: false
  });
  const details = 'A check passed.\n'.repeat(25);
  assert.deepEqual(splitUpdate('The review passed.\n\n' + details), {
    preview: 'The review passed.',
    more: true
  });
  assert.equal(splitUpdate('🌱'.repeat(300)).preview, '🌱'.repeat(260) + '…');
});

test('Directed mentions distinguish parallel workers without guessing from names', () => {
  const rows = [
    { name: 'Byte', title: 'Controller', number: '3a', href: '/chats/a' },
    { name: 'Byte', title: 'View', number: '3c', href: '/chats/b#handoff-two' },
    { name: 'Art Director', title: 'Review', number: '4', href: undefined }
  ];
  const mentions = teamMentions(rows);
  const tag = { text: '@Byte (3c)', title: '3c · View', href: '/chats/b#handoff-two' };
  assert.deepEqual(mentions('Ready', rows[1]), [tag, { text: ' ' }, { text: 'Ready' }]);
  assert.deepEqual(mentions('@byte, ready', rows[1]), [tag, { text: ', ready' }]);
  assert.deepEqual(mentions('@Byte (3c) ready', rows[1]), [tag, { text: ' ready' }]);
  assert.deepEqual(mentions('See @Byte (3c).'), [{ text: 'See ' }, tag, { text: '.' }]);
  assert.deepEqual(mentions('@Art Director'), [
    { text: '@Art Director', title: '4 · Review', href: undefined }
  ]);
  for (const text of ['@Byte', '@Byte (9)', 'email@Byte.example', '@Bytecode', '@Byte-mail'])
    assert.deepEqual(mentions(text), [{ text }]);
});

test('The team timeline interleaves run posts with actual worker notes and keeps failed replies visible', () => {
  const at = (s: number) => new Date(s * 1000).toISOString();
  const feed = teamFeed(
    {
      events: [
        {
          kind: 'team_update',
          id: 'next',
          at: at(2),
          payload: { from: 'build', message: 'Running the new test.' }
        },
        { kind: 'other', id: 'unrelated', at: at(3), payload: { text: 'Outside this team.' } }
      ],
      parentActivity: {
        started: 1500,
        at: 3000,
        status: 'Checking the preview',
        updates: [
          { id: 'progress', role: 'uuli', at: at(3), text: 'I’m checking the new layout.' },
          { id: 'answer', role: 'uuli', at: at(4), text: 'Finishing.' }
        ]
      },
      teamPosts: [
        { id: 'ask', role: 'you', at: at(1), text: 'Check this.' },
        { id: 'answer', role: 'uuli', at: at(4), text: 'Waiting for input.', failed: true }
      ]
    },
    []
  );
  assert.deepEqual(
    feed.map((e) => e.id),
    ['post-ask', 'event-next', 'post-progress', 'post-answer']
  );
  assert.ok(feed[0].kind === 'post' && feed[0].post.role === 'you');
  assert.ok(feed[2].kind === 'post' && feed[2].post.text === 'I’m checking the new layout.');
  assert.ok(feed[3].kind === 'post' && feed[3].post.role === 'uuli' && feed[3].post.failed);
});

test('published worker posts stay in time order as live indicators give way to receipts', () => {
  const at = (s: number) => new Date(1000 * s).toISOString();
  const step = {
    taskId: 't',
    agent: 'byte',
    stage: 'build',
    started: at(1),
    status: 'running',
    attempt: 1,
    ms: 0,
    tokens: 0
  };
  const note = { id: 'first', at: at(2), task: 't', text: 'I am checking input.' };
  const details = {
    events: [],
    teamHistory: [
      { id: 'second', at: at(4), task: 't', text: 'I tested keyboard input.' },
      note,
      note,
      { ...note, task: 'elsewhere', id: 'unrelated' },
      { id: 'activity', action: true as const, at: at(3), text: 'Checking the preview' }
    ]
  };
  const ids = ['history-first', 'history-activity', 'history-second', 'task-t'];
  const live = teamFeed(details, [step]);
  assert.deepEqual(
    live.map((e) => e.id),
    ids
  );
  assert.ok(live.at(-1)?.kind === 'step');
  const done = teamFeed(details, [
    { ...step, status: 'completed', finished: at(5), summary: 'The feature passed.' }
  ]);
  assert.deepEqual(
    done.map((e) => e.id),
    ids
  );
  assert.deepEqual(
    done.slice(0, 3).map((e) => 'text' in e && e.text),
    [note.text, 'Checking the preview', 'I tested keyboard input.']
  );
});
