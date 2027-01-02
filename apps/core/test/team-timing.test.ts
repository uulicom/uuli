import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  teamRows,
  progressGroups,
  progressGroup,
  teamFeed,
  teamConversation,
  stepPosts
} from '#lib/chats/team-feed.ts';
import { teamMap } from '#lib/chats/team-map.ts';
import { workerSteps, type SidebarRun } from '#lib/chats/sidebar-runs.ts';
import { displaySteps, pathLayers, stepNumber } from '#lib/chats/workflow-paths.ts';
import type { Details, Ticket } from '#lib/chats/workflow-activity.ts';

const ids = ['plan', 'design', 'split', 'a', 'b', 'c', 'd', 'merge'];
const builders = ids.slice(3, 7);
const stages = ids.map((id) => ({ id, dependsOn: id === 'merge' ? builders : [] }));
const firsts = [
  [0, 5],
  [6, 10],
  [11, 15],
  [16, 22],
  [17, 23],
  [18, 24],
  [19, 25],
  [26, 30]
];
const turns = firsts.map(([firstStarted, firstFinished], i) => ({
  firstStarted,
  firstFinished,
  started: i === 1 ? 12 : firstStarted,
  finished: i === 1 ? 14 : firstFinished,
  status: 'completed',
  attempt: 1
}));
const iso = (n: number) => new Date(n * 1000).toISOString();
const expected = ['1', '2', '3', '4a', '4b', '4c', '4d', '5'];

test('the first assignment, not a later reactivation, determines group numbers and real inputs', () => {
  const details = {
    stages: stages.map((s, i) => ({ ...s, envelope: i === 0 ? {} : undefined })),
    steps: turns.map((turn, i) => ({
      ...turn,
      task: 'task' + i,
      stage: ids[i],
      firstStarted: iso(turn.firstStarted),
      firstFinished: iso(turn.firstFinished),
      started: iso(turn.started),
      finished: iso(turn.finished)
    }))
  } as unknown as Details;
  const rows = teamRows(details, { idx: 7, runstate: 'running' } as Ticket, new Set(), []);
  assert.deepEqual(
    rows.map((s) => s.number),
    expected
  );
  assert.deepEqual(
    pathLayers(rows).map((layer) => layer.map((s) => s.id)),
    [['plan'], ['design'], ['split'], builders, ['merge']]
  );
  const map = teamMap(rows, false);
  assert.deepEqual(
    map.layers.map((layer) => layer.flatMap((n) => n.ids)),
    [['plan'], ['design'], ['split'], builders, ['merge']]
  );
  assert.deepEqual(
    map.edges,
    builders.map((id) => ({ from: 'step:' + id, to: 'step:merge' }))
  );
  assert.deepEqual(teamMap(rows, true).edges, [{ from: 'group:a', to: 'step:merge' }]);
  assert.deepEqual(
    details.stages.map((s) => s.dependsOn),
    stages.map((s) => s.dependsOn)
  );
});

test('sidebar uses the same numbering and preserves original indices and the first attempt', () => {
  const run = {
    orchestrated: true,
    stages: stages.map((s, i) => ({
      after: s.dependsOn.map((p) => ids.indexOf(p) + 1),
      attempts: i === 1 ? [turns[1], { ...turns[2], attempt: 2 }] : [turns[i]]
    }))
  } as unknown as SidebarRun;
  const steps = workerSteps(run);
  assert.deepEqual(
    steps.map((s) => stepNumber(steps, s.i)),
    expected
  );
  assert.deepEqual(
    pathLayers(steps).map((layer) => layer.map((s) => s.i)),
    [[0], [1], [2], [3, 4, 5, 6], [7]]
  );
});

test('overlap requires one instant in common, excluding queued and unknown intervals', () => {
  const rows = displaySteps(
    ids.map((id) => ({ id })),
    true,
    [
      { attempt: 1, firstStarted: 1, firstFinished: 4 },
      { attempt: 1, firstStarted: 2, firstFinished: 6 },
      { attempt: 1, firstStarted: 4, firstFinished: 7 },
      { attempt: 1, firstStarted: 8, status: 'running' },
      { attempt: 1, firstStarted: 9, status: 'running' },
      { attempt: 1, firstStarted: 10, status: 'waiting_user' },
      { attempt: 1, started: 5, status: 'queued' },
      undefined
    ]
  );
  assert.deepEqual(
    rows.map((s, i) => stepNumber(rows, i)),
    ['1a', '1b', '2', '3a', '3b', '4', '5', '6']
  );
  assert.deepEqual(teamMap(rows, false).edges, []);
});

test('explicit inputs precede their readers, and untimed workflows keep their original paths', () => {
  const paths = [
    { id: 'start', dependsOn: [] },
    { id: 'a', dependsOn: ['start'] },
    { id: 'b', dependsOn: ['start'] }
  ];
  const timed = displaySteps(paths, true, [turns[1], turns[0], turns[2]]);
  assert.deepEqual(
    timed.map((s, i) => stepNumber(timed, i)),
    ['1', '2', '3']
  );
  assert.deepEqual(
    teamMap(timed, false).edges.map((e) => e.to),
    ['step:a', 'step:b']
  );
  for (const rows of [displaySteps(paths, false, turns), displaySteps(paths, true, [])]) {
    assert.deepEqual(
      rows.map((s, i) => stepNumber(rows, i)),
      ['1', '2a', '2b']
    );
  }
});

test('first starts order assignments without changing their chat indices or creating handoffs', () => {
  const assignments = [{ id: 'later' }, { id: 'first' }, { id: 'second' }];
  const rows = displaySteps(assignments, true, [turns[2], turns[0], turns[1]]);
  assert.deepEqual(
    rows.map((s, i) => stepNumber(rows, i)),
    ['3', '1', '2']
  );
  const map = teamMap(rows, false);
  assert.deepEqual(
    map.layers.map((layer) => layer[0].ids[0]),
    ['first', 'second', 'later']
  );
  assert.deepEqual(map.edges, []);
  assert.deepEqual(assignments, [{ id: 'later' }, { id: 'first' }, { id: 'second' }]);
});

test('progress prioritizes decisions, counts every pass and leaves the map order alone', () => {
  const details = {
    stages: ['first', 'second', 'third', 'fourth'].map((id) => ({ id, name: id })),
    steps: [
      { stage: 'first', task: 'a', status: 'completed', attempt: 1, tokens: 12, ms: 100 },
      { stage: 'second', task: 'b', status: 'failed', attempt: 1, tokens: 31, ms: 210 },
      { stage: 'second', task: 'c', status: 'running', attempt: 2, tokens: 28, ms: 402 },
      { stage: 'third', task: 'd', status: 'waiting_user', attempt: 1, tokens: 21, ms: 610 }
    ]
  } as unknown as Details;
  const rows = teamRows(details, { idx: 1, runstate: 'running' } as Ticket, new Set(), []);
  const groups = progressGroups(rows);
  assert.deepEqual(
    groups.map((group) => progressGroup(group[0])),
    ['Needs you', 'Working', 'Up next', 'Completed']
  );
  const progress = groups.flat();
  assert.deepEqual(
    progress.map((row) => row.id),
    ['third', 'second', 'fourth', 'first']
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ['first', 'second', 'third', 'fourth']
  );
  assert.equal(progress[1].usage?.tokens, 59);
  assert.equal(progress[1].usage?.ms, 612);
  assert.equal(progress[2].usage, undefined);
});

test('a step filter includes incoming and outgoing handoffs without mixing in unrelated steps', () => {
  const feed = teamFeed(
    {
      events: [
        { kind: 'team_message', payload: { from: 'a', to: 'b', text: 'First handoff' } },
        { kind: 'team_message', payload: { from: 'b', to: 'c', text: 'Second handoff' } },
        { kind: 'team_message', payload: { from: 'c', to: 'a', text: 'Third handoff' } }
      ]
    },
    ['a', 'b', 'c'].map((stage) => ({
      stage,
      taskId: stage,
      agent: 'worker',
      attempt: 1,
      ms: 500,
      tokens: 10,
      status: 'completed'
    }))
  );
  assert.deepEqual(
    stepPosts(feed, 'b').map((p) => p.id),
    ['task-b', 'event-0', 'event-1']
  );
  assert.equal(stepPosts(feed), feed);
});

test('a single active worker and its actions stay out of chat while requests remain visible', () => {
  const feed = teamFeed(
    {
      teamHistory: [
        { id: 'read', task: '0', action: true, text: 'Reading', at: '2026-01-01T00:00:00Z' },
        { id: 'note', task: '0', text: 'Found the cause', at: '2026-01-01T00:01:00Z' }
      ],
      events: [
        { kind: 'team_message', payload: { from: 'a', to: 'b', text: 'Can you check this?' } }
      ]
    },
    ['running', 'waiting_user', 'failed', 'completed'].map((status, i) => ({
      stage: i ? 'b' : 'a',
      taskId: String(i),
      agent: 'worker',
      attempt: 1,
      ms: 10,
      tokens: 3,
      status,
      summary: i === 3 ? 'Checked the changes' : undefined
    }))
  );
  const { messages, live, actions } = teamConversation(feed);
  assert.deepEqual(
    messages.map((m) => m.id),
    ['task-1', 'task-2', 'task-3', 'event-0', 'history-note']
  );
  assert.deepEqual(
    live.map((m) => m.id),
    ['task-0']
  );
  assert.deepEqual(
    actions.map((m) => m.id),
    ['history-read']
  );
  assert.equal(teamConversation(stepPosts(feed, 'b')).actions.length, 0);
});

test('a named specialist keeps the portrait and shows the current attempt’s model and handoff', () => {
  const standIn = {
    id: 'standin-test',
    name: 'Pat',
    specialty: 'Design',
    icon: 'portrait:guest-1'
  };
  const details = {
    stages: [
      { id: 'layout', name: 'Layout', standIn, modelSpec: { provider: 'claude', model: 'first' } }
    ],
    steps: [1, 2].map((attempt) => ({
      stage: 'layout',
      task: 'pass-' + attempt,
      child: 'same',
      agent: standIn.id,
      attempt,
      status: 'completed',
      modelSpec: { provider: 'codex', model: 'model-' + attempt }
    }))
  } as unknown as Details;
  const [row] = teamRows(details, { idx: 0, runstate: 'completed' } as Ticket, new Set(), []);
  assert.equal(row.spec, undefined);
  assert.equal(row.agent.icon, standIn.icon);
  assert.equal(row.responsibility, 'Design');
  assert.equal(row.modelSpec?.model, 'model-2');
  assert.match(row.href!, /^\/chats\/same#.*pass-2/);
});
