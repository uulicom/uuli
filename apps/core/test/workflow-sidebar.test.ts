import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatStatus } from '../src/lib/chats/activity.ts';
import { useThrowawayHome } from './home.ts';
import {
  folderItemCount,
  groupHandoffs,
  groupRuns,
  inputFirst,
  isListedSummary,
  missingRunChat,
  layers,
  runBadge,
  runProgress,
  teamReviews,
  runActivityLink,
  runLink,
  type SidebarRun
} from '../src/lib/chats/sidebar-runs.ts';

useThrowawayHome('workflow-sidebar', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { GET } = await import('../src/routes/api/agents/+server.ts');
async function read(query: string) {
  return (
    await GET({ url: new URL('http://localhost/api/agents?' + query) } as Parameters<typeof GET>[0])
  ).json();
}
const snapshot = async () => (await read('sidebar')).runs as SidebarRun[];

test('a new run can finish before its parent and worker enter the chat list', () => {
  const steps = [{ name: 'Memo', agent: 'Mira', children: ['worker'], attempts: [] }];
  const runs = [{ parent: 'orchard', stages: steps }];
  const parent = { id: 'orchard' };
  assert.equal(missingRunChat([], []), false);
  assert.equal(missingRunChat([{ parent: 'orchard', stages: [] }], []), true);
  assert.equal(missingRunChat(runs, [parent]), true);
  assert.equal(missingRunChat(runs, [parent, { id: 'worker' }]), false);
});

test('a team summary counts once when the full set of runs is visible', () => {
  const a = { id: 'apricots' },
    b = { id: 'plums' };
  assert.equal(isListedSummary([a]), false);
  assert.equal(isListedSummary([a], []), false);
  assert.equal(isListedSummary([a], [b]), false);
  assert.equal(isListedSummary([a], [a, b]), false);
  assert.equal(isListedSummary([a, b], [a]), true);
  assert.equal(isListedSummary([a, b], [a, b]), true);
});

test('progress counts finished steps across expanded paths, retries and shared review attempts', () => {
  const stages: SidebarRun['stages'] = Array.from({ length: 18 }, (_, i) => ({
    agent: 'Byte',
    name: 'Build ' + i,
    children: [],
    after: [0],
    attempts: []
  }));
  function record(i: number, attempt: number, status: SidebarRun['status']) {
    stages[i].attempts.push({
      taskId: String(i) + '-' + stages[i].attempts.length,
      attempt,
      agent: 'Byte',
      status
    });
  }
  for (let i = 1; i <= 10; i++) record(i, 1, 'completed');
  record(0, 1, 'running');
  record(11, 1, 'cancelled');
  record(12, 1, 'failed');
  assert.deepEqual(runProgress({ stages }), { done: 10, total: 18 });
  record(2, 2, 'waiting_user');
  record(12, 2, 'completed');
  record(12, 2, 'running');
  assert.deepEqual(runProgress({ stages }), { done: 9, total: 18 });
  stages[12].attempts[2].status = 'completed';
  assert.deepEqual(runProgress({ stages }), { done: 10, total: 18 });
});

test('five stacks represent fifteen workers, including read, paused, stopped and queued stages', async () => {
  const { db } = await memory();
  await db.exec(`insert into chats(id,title) values('parent','Orchard');
    insert into chats(id,title,context) values('single','Single','handoff:parent')`);
  const agents = ['builtin-architect', 'builtin-builder', 'builtin-reviewer'];
  const stages = ['Design', 'Build', 'Review'].map((name, i) => ({
    name,
    id: name,
    interaction: 'autonomous',
    role: ['plan', 'build', 'review'][i],
    workers: [{ id: agents[i], instructions: 'private instructions' }]
  }));
  for (const [i, runstate] of [
    'completed',
    'waiting_gate',
    'needs_user',
    'cancelled',
    'running'
  ].entries()) {
    const idx = i === 2 ? 1 : 2;
    await db.query(
      `insert into workflow_runs(id,parent_chat_id,title,status,current_stage_index,stages,created_at,updated_at)
      values($1,'parent',$2,$3,$4,$5,now()-interval '5 minutes',now())`,
      ['run' + i, 'Build ' + i, runstate, idx, JSON.stringify(stages)]
    );
    for (const [j, stage] of stages.entries()) {
      const id = 'chat' + i + j;
      await db.query("insert into chats(id,title,context) values($1,'Worker','handoff:parent')", [
        id
      ]);
      await db.query(
        `insert into workflow_tasks(id,run_id,child_chat_id,stage_id,agent_id,title,brief,target,workspace,status)
        values($1,$2,$1,$3,$4,'Task','private brief','{"cli":"codex","profileId":"secret profile"}','{}',$5)`,
        [
          id,
          'run' + i,
          stage.id,
          agents[j],
          idx === j && i === 2 ? 'waiting_user' : idx === j && i === 4 ? 'running' : 'completed'
        ]
      );
    }
  }
  const runs = await snapshot();
  const { parents, children } = groupRuns(runs);
  assert.equal(parents.get('parent')?.length, 5);
  assert.equal(children.size, 15);
  const gate = children.get('chat12')!;
  assert.equal(runBadge(gate).label, 'Ready');
  assert.deepEqual(runProgress(gate), { done: 3, total: 3 });
  assert.deepEqual(runProgress(children.get('chat02')!), { done: 3, total: 3 });
  assert.deepEqual(runProgress(children.get('chat42')!), { done: 2, total: 3 });
  const count = (ids: string[]) =>
    folderItemCount(
      ids.map((id) => ({ id })),
      (id) => parents.get(id) ?? [],
      (id) => children.get(id)
    );
  assert.equal(count(['parent', 'single', ...children.keys()]), 7);
  assert.equal(count(['parent']), 6);
  assert.equal(count(['chat00', 'chat01', 'chat02']), 1);
  assert.equal(children.has('single'), false);
  assert.doesNotMatch(JSON.stringify(runs), /private|secret/);
  const { archiveChats, unarchiveChats } = await import('../src/lib/server/chat-folders.ts');
  const worker = children.get('chat02')!.child!;
  assert.equal(worker, 'chat02');
  await archiveChats([worker]);
  assert.deepEqual(
    (await snapshot()).map((r) => r.id),
    runs.filter((r) => r.id !== 'run0').map((r) => r.id)
  );
  await unarchiveChats([worker]);
  assert.equal(groupRuns(await snapshot()).children.get(worker)?.id, 'run0');
  const paused = children.get('chat20')!;
  assert.equal(paused, children.get('chat21'));
  assert.equal(runLink(paused), '/chats/chat21');
  assert.equal(runActivityLink(paused), '/agents?tab=activity&run=run2');
  assert.equal(
    runActivityLink({ folder: 'orchard & grove', id: 'fruit/1&2' }),
    '/agents?folder=orchard+%26+grove&tab=activity&run=fruit%2F1%262'
  );
  assert.deepEqual(
    layers(paused).map((s) => s.agent),
    ['Leo', 'Byte', 'Scout']
  );
  assert.deepEqual(
    layers(paused).map((s) => s.mark),
    ['✓', '●', '○']
  );
  assert.equal(
    (await read('parent=parent')).find((r: SidebarRun) => r.id === paused.id).nextAgent,
    'Scout'
  );
  assert.equal(runBadge({ ...paused, runstate: 'waiting_gate' }).label, 'Needs input');
  await db.query('update workflow_tasks set stage_attempt=2,receipt=$1 where id=$2', [
    JSON.stringify({
      summary: 'See the review.',
      findings: [{ severity: 'blocking', resolution: { status: 'deferred' } }]
    }),
    'chat21'
  ]);
  const banner = async () => (await read('parent=parent&workerRun=run2'))[0];
  assert.equal((await banner()).summary, 'A rework blocker was deferred.');
  assert.ok((await read('parent=parent')).every((r: { summary: string | null }) => !r.summary));
  const hud = async () =>
    (await read('parent=parent&guidance=1')).find((r: SidebarRun) => r.id === paused.id);
  assert.match((await hud()).guidance.question, /blocker/);
  const guidance = 'Which starting state should I show?';
  const summary = 'The empty view needs a default. I suggest an empty basket.';
  await db.query("update workflow_tasks set receipt=$1 where id='chat21'", [
    JSON.stringify({ guidance, summary, worktreePath: 'private checkout' })
  ]);
  const card = await hud();
  assert.deepEqual(card.guidance, { question: guidance, detail: summary, explicit: true });
  assert.doesNotMatch(JSON.stringify(card), /private checkout|private brief/);
  assert.deepEqual((await banner()).guidance, card.guidance);
  assert.doesNotMatch(JSON.stringify(await read('parent=parent')), /starting state/);
  assert.doesNotMatch(JSON.stringify(await read('guidance=1')), /starting state/);
  assert.doesNotMatch(JSON.stringify(await snapshot()), /starting state/);
  for (const unread of [true, false]) {
    const status = chatStatus(false, false, unread, [], false, false, undefined, paused);
    assert.equal(status?.label, 'Needs input');
    assert.equal(status?.duration, 300000);
  }
  const refreshed = groupRuns(await snapshot());
  for (const [i, label] of ['Completed', 'Ready', 'Needs input', 'Stopped', 'Running'].entries()) {
    const run = refreshed.children.get('chat' + i + '0')!;
    assert.equal(runBadge(run).label, label);
    if (i !== 4) assert.equal(run.finished! - run.started, 300000);
  }
  await db.exec("update workflow_tasks set status='queued',child_chat_id=null where id='chat42'");
  const queued = (await snapshot()).find((r) => r.id === 'run4')!;
  assert.equal(runBadge(queued).label, 'Waiting');
  assert.equal(runLink(queued), '/chats/chat41');
  await db.exec("update workflow_tasks set child_chat_id=null where run_id='run4'");
  assert.equal(
    runLink((await snapshot()).find((r) => r.id === 'run4')!),
    '/agents?tab=activity&run=run4'
  );
  await db.exec(`update workflow_tasks set status='paused_quota',escalation='{"reset":500}' where id='chat42';
    update workflow_runs set status='paused_quota' where id='run4';
    update chats set title_private=true where id='chat20'`);
  const hidden = await snapshot();
  assert.equal((await banner()).summary, null);
  assert.equal((await hud()).guidance, undefined);
  assert.deepEqual(hidden.find((r) => r.id === 'run4')?.waitReason, {
    kind: 'quota',
    provider: 'Codex',
    resetsAt: 500
  });
  assert.equal(
    hidden.some((r) => r.id === 'run2'),
    false
  );
  await db.exec("update chats set title_private=true where id='parent'");
  assert.deepEqual(await snapshot(), []);
});

test('HUD keeps input ahead of final reviews across chats without changing sidebar order', () => {
  const row = (id: string, runstate: string, idx = 1) => ({
    id,
    runstate,
    idx,
    chain: ['Build', 'Review'],
    status: 'completed'
  });
  const items = [
    row('first', 'waiting_gate'),
    row('question', 'needs_user'),
    row('done', 'completed'),
    row('second', 'waiting_gate'),
    row('middle', 'waiting_gate', 0),
    row('approval', 'running'),
    row('plan', 'waiting_alignment')
  ];
  const ordered = inputFirst(items, (t) => t.id === 'approval');
  assert.deepEqual(
    ordered.map((t) => t.id),
    ['question', 'middle', 'approval', 'plan', 'first', 'done', 'second']
  );
  assert.equal(items[0].id, 'first');
});

test('one incoming card per attempt retains resumed prompts and independent handoffs', () => {
  const spec = { provider: 'claude', model: 'fable', mode: 'ask' } as const;
  const card = {
    direction: 'incoming',
    runId: 'run',
    taskId: 'fable',
    stageId: 'plan',
    stageName: 'Plan',
    attempt: 1,
    toAgent: { id: 'inline-1', name: 'Claude Code', icon: '', spec }
  } as const;
  const line = (
    id: string,
    patch: Partial<import('../src/lib/chats/progress.ts').HandoffCardMeta> = {}
  ) => ({ id, trail: { handoff: { ...card, prompt: id, ...patch } } });
  const grouped = groupHandoffs([
    { ...line('hidden'), blocked: true },
    line('first'),
    { id: 'reply' },
    line('resume'),
    line('resume2'),
    line('out', { direction: 'outgoing' }),
    line('astra', { taskId: 'astra' }),
    line('rework', { attempt: 2 })
  ]);
  assert.deepEqual([...grouped.repeated], ['resume', 'resume2']);
  assert.deepEqual(
    grouped.updates.get('first')?.map((h) => h.prompt),
    ['resume', 'resume2']
  );
  assert.deepEqual(grouped.spec, spec);
  const art = { id: 'standin-designer', name: 'Art', icon: 'portrait:guest-24' };
  const worker = groupHandoffs([
    line('design', { toAgent: art }),
    line('next', { direction: 'outgoing' }),
    { ...line('blocked'), blocked: true }
  ]);
  assert.deepEqual(worker.recipient, art);
  assert.equal(worker.spec, undefined);
  assert.equal(groupHandoffs([{ ...line('hidden'), blocked: true }]).spec, undefined);
});

test('parent reviews target each interrupted run and clear as teams resume', () => {
  const a: Parameters<typeof teamReviews>[0][number] = {
    id: 'a/b',
    title: 'Harvest',
    folder: 'orchard',
    runstate: 'interrupted',
    stages: []
  };
  const b = { ...a, id: 'b', title: 'Plant' };
  const reviews = teamReviews([a, { ...a, id: 'c', runstate: 'running' }, b], new Set());
  assert.deepEqual(
    reviews.map((r) => r.title),
    ['Harvest', 'Plant']
  );
  assert.equal(reviews[0].href, '/agents?folder=orchard&tab=activity&run=a%2Fb&review=1');
  assert.deepEqual(
    teamReviews(
      [
        { ...a, runstate: 'running' },
        { ...b, runstate: 'completed' }
      ],
      new Set()
    ),
    []
  );
});

test('parent decisions follow each team and prioritize open worker requests', () => {
  const run = {
    id: 'a',
    title: 'Harvest',
    folder: null,
    stages: [{ name: 'Build', agent: 'Byte', children: ['x/y'], attempts: [] }]
  };
  const states = ['waiting_alignment', 'waiting_gate', 'needs_user', 'paused_quota'] as const;
  const reviews = teamReviews(
    states.map((runstate) => ({ ...run, id: runstate, runstate })),
    new Set()
  );
  assert.deepEqual(
    reviews.map((r) => r.label),
    ['Review & align', 'Review step', 'Give guidance', 'Review quota']
  );
  assert.equal(new Set(reviews.map((r) => r.notice)).size, states.length);
  for (const review of reviews) assert.ok(review.href.endsWith('&run=' + review.id + '&review=1'));
  const pending = new Set(['x/y']);
  for (const runstate of ['running', 'needs_user'] as const) {
    const decisions = teamReviews([{ ...run, runstate }], pending);
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].href, '/chats/x%2Fy');
  }
  assert.deepEqual(teamReviews([{ ...run, runstate: 'cancelled' }], pending), []);
});
