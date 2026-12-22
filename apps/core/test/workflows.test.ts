import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '@uuli/memory';
import {
  enqueue,
  locked,
  settle,
  decide,
  recover,
  type Step,
  type Task
} from '../src/lib/server/workflows/engine.ts';
import { receipt, reconcile } from '../src/lib/server/workflows/receipt.ts';
import { starterAgents } from '../src/lib/server/workflows/builtins.ts';
import { track, finish } from '../src/lib/server/workflows/store.ts';

const specialists = starterAgents(
  [
    { cli: 'claude', mode: 'plan' },
    { cli: 'codex', mode: 'plan' }
  ],
  '2026-01-01'
);
const finding = { id: 'a', summary: 'Missing check', severity: 'blocking' as const, raisedBy: [] };
const review = receipt('Check the boundary', { outcome: 'findings', findings: [finding] });
const step = (id: string, role: Step['role']): Step => ({
  name: id,
  id,
  role,
  interaction: 'autonomous',
  goal: 'Check the fixture',
  gate: 'auto',
  workspace: { mode: 'new_worktree' },
  parallelism: 'single',
  briefTemplate: '',
  workers: [specialists[0]]
});

test('only the parent can relay a complete aligned artifact to its active worker', async () => {
  const { workers, replyToWorker } = await import('../src/lib/server/workflows/active.ts');
  const received: string[] = [];
  const controller = new AbortController();
  const approved = 'Do not delete the example';
  const worker = {
    controller,
    task: { id: 'task' },
    run: {
      parent_chat_id: 'parent',
      artifacts: { spec: { content: approved, alignedByUser: true } }
    },
    answerQuestion: (s: string) => {
      received.push(s);
      return true;
    }
  } as unknown as import('../src/lib/server/workflows/active.ts').Worker;
  workers.set('child', worker);
  try {
    assert.equal(replyToWorker('other', 'task', approved), false);
    assert.equal(replyToWorker('parent', 'other', approved), false);
    assert.equal(replyToWorker('parent', 'task', 'delete the example'), false);
    assert.equal(replyToWorker('parent', 'task', approved), true);
    controller.abort();
    assert.equal(replyToWorker('parent', 'task', approved), false);
    assert.deepEqual(received, [approved]);
  } finally {
    workers.delete('child');
  }
});

test('a passage ID resolves locally to the entire approved paragraph unchanged', async () => {
  const { passageChoice } = await import('../src/lib/server/workflows/triage.ts');
  const paragraph = '  The trail color is teal.\r\nKeep the border white.  ';
  const choice = passageChoice('What is the trail color?', ['Title\r\n\r\n' + paragraph]);
  assert.ok(choice);
  assert.equal(choice.inputs[2], 'Approved passage P1.2:\n' + paragraph);
  assert.equal(choice.resolve('P1.2'), paragraph);
  for (const invalid of ['P1.3', ' P1.2', '[1] P1.2', paragraph, 'teal', 2, ['P1.2'], null])
    assert.equal(choice.resolve(invalid), undefined);
});

test('ambiguous selections, oversized passages and permission requests defer', async () => {
  const { passageChoice } = await import('../src/lib/server/workflows/triage.ts');
  const question = 'What is the trail color?';
  const sources = ['The trail color is teal.', 'The trail color is red.'];
  const choice = passageChoice(question, sources);
  assert.ok(choice);
  assert.equal(choice.inputs.length, 3);
  assert.equal(choice.resolve(''), undefined);
  assert.equal(choice.resolve('P1.1, P2.1'), undefined);
  assert.equal(passageChoice('May I publish?', sources), undefined);
  assert.equal(passageChoice(question, ['x'.repeat(2001)]), undefined);
  const limit = 'x'.repeat(2000);
  assert.equal(passageChoice(question, [limit])?.resolve('P1.1'), limit);
});

test('semantic pairs preserve both reports and cannot erase a blocker', () => {
  const other = { ...finding, id: 'b', summary: 'Guard is absent' };
  const reviews = [
    { reviewer: 'one', receipt: review },
    {
      reviewer: 'two',
      receipt: receipt('second', {
        findings: [other, { ...other, id: 'c', severity: 'suggestion', summary: 'Optional change' }]
      })
    }
  ];
  const merged = reconcile(reviews, [[0, 2], [0, 1], [0, 1], null, [9, 9]]);
  assert.equal(merged.agreed.length, 1);
  assert.deepEqual(merged.agreed[0].raisedBy, ['one', 'two']);
  assert.match(merged.agreed[0].summary, /Missing check/);
  assert.match(merged.agreed[0].summary, /Guard is absent/);
  assert.equal(merged.suggestions.length, 1);
  assert.equal(merged.signature, reconcile(reviews).signature);
});

test('closed findings never count toward rework, pairing or repeat signatures', () => {
  const fixed = Array.from({ length: 14 }, (_, i) => ({
    ...finding,
    id: 'old-' + i,
    summary: 'Resolved ' + i,
    resolution: { status: 'fixed' as const }
  }));
  const report = { reviewer: 'one', receipt: receipt('Prior work', { findings: fixed }) };
  const active = { reviewer: 'two', receipt: review };
  const mixed = reconcile([report, active], [[0, 1]]);
  assert.equal(mixed.single.length, 1);
  assert.deepEqual(mixed.single[0].raisedBy, ['two']);
  assert.equal(mixed.agreed.length, 0);
  assert.equal(mixed.signature, reconcile([active]).signature);
  const done = reconcile([report, { ...report, reviewer: 'two' }]);
  assert.deepEqual([done.single, done.agreed, done.signature], [[], [], '[]']);
  const closed = {
    ...report,
    receipt: receipt('Done', { findings: [{ ...finding, resolution: { status: 'fixed' } }] })
  };
  assert.deepEqual(reconcile([closed, active]), reconcile([active]));
  assert.deepEqual(reconcile([active, closed]), reconcile([active]));
});

test('portable targets and reviewer attribution', () => {
  assert.equal(specialists[3].target.cli, 'codex');
  const result = reconcile([
    { reviewer: 'one', receipt: review },
    { reviewer: 'two', receipt: review }
  ]);
  assert.deepEqual(result.agreed[0].raisedBy, ['one', 'two']);
  assert.equal(result.single.length, 0);
  assert.deepEqual(finding.raisedBy, []);
});

test('PGlite locks alignment, serializes reviewers and stops repeated rework', async (t) => {
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const db = mem.db;
  await db.exec("insert into chats(id,title) values ('parent','Orchard'),('child','Map')");
  const stages: Step[] = [
    { ...step('align', 'pm'), interaction: 'collaborate' },
    step('build', 'build'),
    {
      ...step('review', 'review'),
      workers: specialists.slice(2),
      parallelism: 'fan_out',
      loop: { on: 'blocking_findings', backToStageId: 'build' }
    }
  ];
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values('r','parent','Map','draft',$1)",
    [JSON.stringify(stages)]
  );
  await db.transaction(async (tx) => enqueue(tx, (await locked(tx, 'r'))!, 0));
  const take = async () =>
    (
      await db.query<Task>(
        "update workflow_tasks set status='running' where run_id='r' and status='queued' returning *"
      )
    ).rows;
  await settle(db, (await take())[0], receipt('Draft'), 'waiting_alignment');
  assert.equal((await take()).length, 0);
  const firstVersion = (await locked(db, 'r'))!.version;
  assert.equal(await decide(db, 'r', firstVersion, 'refine', 'Check pear trees too'), true);
  const [refinement] = await take();
  assert.equal(refinement.stage_id, 'align');
  assert.match(refinement.brief, /Check pear trees too/);
  assert.deepEqual((await locked(db, 'r'))!.artifacts, {});
  await settle(db, refinement, receipt('Updated draft'), 'waiting_alignment');
  const version = (await locked(db, 'r'))!.version;
  assert.equal(await decide(db, 'r', version, 'align', 'Keep the orchard'), true);
  assert.equal(await decide(db, 'r', version, 'align', 'Stale'), false);
  for (const pass of [1, 2]) {
    const builders = await take();
    assert.equal(builders.length, 1);
    assert.match(builders[0].brief, /Keep the orchard/);
    assert.equal(builders[0].stage_attempt, pass);
    if (pass === 2) {
      assert.equal(builders[0].workspace.mode, 'shared_worktree');
      assert.match(builders[0].brief, /Missing check/);
    }
    const rework =
      pass === 2
        ? {
            findings: [
              {
                ...finding,
                id:
                  [...specialists.slice(2)].find((a) => builders[0].brief.includes(a.id + '/a'))!
                    .id + '/a',
                resolution: { status: 'fixed' as const }
              }
            ]
          }
        : {};
    await settle(db, builders[0], receipt('Done', rework), 'completed');
    const reviewers = await take();
    assert.equal(reviewers.length, 2);
    await Promise.all(
      [...reviewers, reviewers[0]].map((worker) => settle(db, worker, review, 'completed'))
    );
  }
  assert.equal((await locked(db, 'r'))!.status, 'needs_user');
  assert.equal((await take()).length, 0);

  const ids = await track(db, {
    parent: 'parent',
    child: 'child',
    batch: 'batch',
    title: 'Map',
    brief: 'Check',
    target: specialists[0].target,
    isolated: true
  });
  const ledger = await mem.startEgress({
    ...ids,
    purpose: 'chat',
    to: 'codex',
    profile: null,
    model: null,
    tools: false,
    bytes: 12,
    withheld: [],
    pieces: null
  });
  await mem.finishEgress(ledger, {
    ok: true,
    tokens: 17,
    inputTokens: 12,
    outputTokens: 5,
    cacheReadTokens: 8,
    cacheWriteTokens: 2,
    ms: 40
  });
  const row = (await mem.egress({ limit: 1 }))[0];
  assert.equal(row.taskId, ids.taskId);
  assert.equal(row.cacheReadTokens, 8);
  assert.equal(row.tokens, 17);
  await recover(db, ['child']);
  assert.equal((await locked(db, ids.runId))!.status, 'running');
  await recover(db, []);
  await finish(db, ids, 'completed');
  assert.equal((await locked(db, ids.runId))!.status, 'interrupted');
  const paused = await track(db, {
    parent: 'parent',
    child: 'child',
    batch: 'batch',
    title: 'Inspect',
    brief: 'Review the orchard',
    target: specialists[0].target,
    isolated: true,
    gate: 'pause'
  });
  await finish(db, paused, 'completed', receipt('Checked the map'));
  const gate = (await locked(db, paused.runId))!;
  assert.equal(gate.status, 'waiting_gate');
  assert.equal(await decide(db, gate.id, gate.version, 'advance', ''), true);
  assert.equal((await locked(db, gate.id))!.status, 'completed');
  await db.exec("delete from chats where id='parent'");
  assert.equal(await locked(db, 'r'), undefined);
});

test('one reviewed split locks the spec and gives each build an independent review path', async (t) => {
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const { db } = mem;
  await db.exec("insert into chats(id,title) values ('parent','Orchard')");
  const stages = [
    { ...step('align', 'plan'), interaction: 'collaborate' },
    step('build', 'build'),
    { ...step('review', 'review'), workspace: { mode: 'shared_worktree' } }
  ];
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values('source','parent','Orchard','draft',$1)",
    [JSON.stringify(stages)]
  );
  await db.transaction(async (tx) => enqueue(tx, (await locked(tx, 'source'))!, 0));
  const task = (await db.query<Task>("update workflow_tasks set status='running' returning *"))
    .rows[0];
  await settle(db, task, receipt('Draft'), 'waiting_alignment');
  const version = (await locked(db, 'source'))!.version;
  const split = (briefs: string[]) =>
    decide(db, 'source', version, 'align', 'Approved orchard', briefs);
  assert.equal(await split(['Repeat', 'Repeat']), false);
  assert.equal(await split(['North', 'South']), true);
  assert.equal(await split(['East', 'West']), false);
  const builders = (
    await db.query<Task>(
      "update workflow_tasks set status='running' where stage_id='build' returning *"
    )
  ).rows;
  assert.equal(new Set(builders.map((t) => t.run_id)).size, 2);
  for (const builder of builders) {
    assert.match(builder.brief, /Approved orchard/);
    assert.match(builder.brief, builder.run_id === 'source' ? /North/ : /South/);
    await settle(db, builder, receipt('Built'), 'completed');
  }
  assert.equal(
    (
      await db.query(
        "select distinct run_id from workflow_tasks where stage_id='review' and status='queued'"
      )
    ).rows.length,
    2
  );
});

test('structured slices restrict inputs and never multiply workers per checkout', async (t) => {
  const { parseBuilds } = await import('../src/lib/server/workflows/builds.ts');
  const a = { id: 'a', title: 'North', brief: 'Plant trees' };
  const b = { id: 'b', title: 'South', brief: 'Plant shrubs', agentId: 'other' };
  for (const invalid of [
    [a],
    [a, a],
    [a, { ...b, wave: 3 }],
    [a, { ...b, brief: 'x'.repeat(4001) }],
    [a, { ...b, target: { mode: 'auto' } }],
    [a, { ...b, scopePaths: [123] }]
  ])
    assert.equal(parseBuilds(invalid), undefined);
  const many = Array.from({ length: 17 }, (_, i) => ({ ...a, title: String(i), id: String(i) }));
  assert.equal(parseBuilds(many), undefined);
  assert.equal(parseBuilds(many.slice(0, 16))?.length, 16);
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const { db } = mem;
  await db.exec("insert into chats(id,title) values ('parent','Orchard')");
  const stages = [
    { ...step('pm', 'pm'), interaction: 'collaborate' },
    { ...step('build', 'build'), workers: [specialists[0], { ...specialists[1], id: 'other' }] }
  ];
  await db.query(
    "insert into workflow_runs(id,batch_id,parent_chat_id,title,status,stages) values ('r','existing','parent','Garden','waiting_alignment',$1)",
    [JSON.stringify(stages)]
  );
  await db.exec(
    "insert into workflow_tasks(id,run_id,stage_id,title,brief,target,workspace,status) values ('task','r','pm','Plan','Plan','{}','{}','waiting_alignment')"
  );
  assert.equal(await decide(db, 'r', 1, 'align', 'Spec', [a, b]), true);
  const result = await db.query<{ title: string; agent_id: string; batch_id: string }>(
    "select t.title,agent_id,batch_id from workflow_tasks t join workflow_runs r on t.run_id=r.id where t.stage_id='build' order by t.title"
  );
  assert.deepEqual(result.rows, [
    { title: 'North', agent_id: specialists[0].id, batch_id: 'existing' },
    { title: 'South', agent_id: 'other', batch_id: 'existing' }
  ]);
});

test('only a confirmed sign-off on the exact approved PR unblocks a dependent wave', async (t) => {
  const { finishMergedWave } = await import('../src/lib/server/workflows/engine.ts');
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const { db } = mem;
  await db.exec("insert into chats(id,title) values ('parent','Orchard')");
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages,initiative_id,build_wave) values ('r','parent','Base','waiting_gate',$1,'x',1), ('s','parent','Feature','running',$1,'x',2)",
    [JSON.stringify([step('build', 'build')])]
  );
  const job = {
    state: 'merged' as const,
    merge: true,
    branch: 'work',
    repo: 'orchard/fruit',
    number: 5,
    sha: 'a'.repeat(40),
    base: 'main',
    mergeSha: 'b'.repeat(40),
    account: 'test',
    auto: false,
    profile: 'fake',
    until: 50
  };
  for (const invalid of [
    { ...job, state: 'uncertain' as const },
    { ...job, number: 3 },
    { ...job, mergeSha: undefined },
    { ...job, merge: false },
    { ...job, sha: 'c'.repeat(40) }
  ])
    assert.equal(await finishMergedWave(db, 'r', 1, job, invalid), false);
  assert.equal(await finishMergedWave(db, 'r', 1, job, job), true);
  assert.equal(await finishMergedWave(db, 'r', 1, job, job), false);
  assert.equal((await locked(db, 'r'))?.status, 'completed');
  assert.equal(
    (await db.query("select payload->>'sha' as sha from workflow_events where kind='wave_merge'"))
      .rows[0].sha,
    job.mergeSha
  );
});

test('ad hoc review loops, deferred rework and versioned acceptance follow the reported transition', async (t) => {
  const { handoffStages, chainStages } = await import('../src/lib/chats/handoff-plan.ts');
  const { handoffPreview, reportState } = await import('../src/lib/server/workflows/engine.ts');
  const agents = [
    specialists[0],
    specialists.find((a) => a.role === 'build')!,
    specialists.find((a) => a.role === 'review')!
  ];
  const tasks = agents.map((a) => ({ agentId: a.id, goal: 'Check fixture' }));
  const handoff = handoffStages(tasks, agents);
  assert.deepEqual(handoff[2].loop, {
    on: 'blocking_findings',
    backToStageId: 'step-2',
    maxLoops: 3
  });
  const chain = chainStages(
    tasks.map((task, i) => ({
      ...task,
      role: agents[i].role,
      mode: 'ask',
      workspace: i ? 'shared_worktree' : 'new_worktree',
      gate: i === 2 ? 'pause' : 'auto'
    })),
    (id) => id
  );
  assert.deepEqual(chain[2].loop, {
    on: 'blocking_findings',
    backToStageId: 'chain-2',
    maxLoops: 3
  });
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const db = mem.db;
  await db.exec("insert into chats(id,title) values ('parent','Tree')");
  const stages = handoff.map((stage, i) => ({ ...stage, workers: [agents[i]] }));
  async function launch(id: string, plan: Step[]) {
    await db.query(
      "insert into workflow_runs(id,parent_chat_id,title,status,stages) values($1,'parent','Map','draft',$2)",
      [id, JSON.stringify(plan)]
    );
    await db.transaction(async (tx) => enqueue(tx, (await locked(tx, id))!, 0));
  }
  const take = async () =>
    (
      await db.query<Task>(
        "update workflow_tasks set status='running' where status='queued' returning *"
      )
    ).rows[0];
  const run = async () => (await locked(db, 'r'))!;
  await launch('r', stages.slice(1));
  const first = await take();
  const deferred = receipt('Built', {
    findings: [{ ...finding, resolution: { status: 'deferred' } }]
  });
  assert.equal(reportState(stages[1], deferred, true), 'completed');
  assert.ok(
    (await handoffPreview(db, await run(), first, deferred)).includes(
      'hand off to ' + agents[2].name
    )
  );
  await settle(db, first, deferred, 'completed');
  const scout = await take();
  assert.match(scout.brief, /Missing check/);
  assert.equal(
    reportState(stages[2], { ...review, checks: [{ name: 'Lint', passed: false }] }, true),
    'completed'
  );
  assert.match(await handoffPreview(db, await run(), scout, review), /for rework/);
  await settle(db, scout, review, 'completed');
  const retry = await take();
  assert.equal(retry.stage_attempt, 2);
  assert.equal(retry.workspace.fromStageId, first.stage_id);
  assert.match(await handoffPreview(db, await run(), retry, deferred), /deferred.*pause/);
  assert.match(
    await handoffPreview(db, await run(), retry, receipt('Done')),
    /Awaiting resolution/
  );
  await settle(db, retry, deferred, 'completed');
  const paused = await run();
  assert.equal(paused.status, 'needs_user');
  assert.equal(await decide(db, 'r', paused.version - 1, 'advance', ''), false);
  assert.equal(await decide(db, 'r', paused.version, 'advance', ''), true);
  assert.equal(await decide(db, 'r', paused.version, 'advance', ''), false);
  const next = await take();
  assert.equal(next.stage_id, scout.stage_id);
  assert.match(await handoffPreview(db, await run(), next, review), /pause/);
  await settle(db, next, review, 'completed');
  assert.equal((await run()).status, 'needs_user');
  assert.equal(await decide(db, 'r', (await run()).version, 'advance', ''), false);
  await launch('solo', [{ ...stages[2], loop: undefined }]);
  await settle(db, await take(), review, 'completed');
  assert.equal((await locked(db, 'solo'))!.status, 'needs_user');
});

test('worker cards follow each queued task through three rework loops and hide archived attempts', async (t) => {
  const { receiveHandoff } = await import('../src/lib/server/workflows/cards.ts');
  const { sidebarRuns } = await import('../src/lib/server/workflows/sidebar.ts');
  type Card = import('../src/lib/chats/progress.ts').HandoffCardMeta;
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const db = mem.db;
  const stages = [
    step('Plan', 'pm'),
    step('Build', 'build'),
    {
      ...step('Review', 'review'),
      loop: { on: 'blocking_findings', backToStageId: 'Build', maxLoops: 3 }
    }
  ];
  for (const stage of stages) stage.workers = [specialists.find((s) => s.role === stage.role)!];
  await db.exec(
    "insert into chats(id,title,context) values ('parent','Orchard','agent:builtin-architect')"
  );
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values('r','parent','Map','draft',$1)",
    [JSON.stringify(stages)]
  );
  const run = async () => (await locked(db, 'r'))!;
  await enqueue(db, await run(), 0);
  const cards = async (id: string) =>
    (
      await db.query<{ card: Card; text: string; others_read: boolean }>(
        "select trail->'handoff' as card,text,others_read from chat_messages where chat_id=$1 order by created_at",
        [id]
      )
    ).rows;
  const sidebar = async () =>
    (await sidebarRuns(db, { active: 0, limit: 4, perFolder: new Map() }, 'Plan1'))[0];
  const start = async (id: string) => {
    await db.query("insert into chats(id,title,context) values($1,'Worker','handoff:parent')", [
      id
    ]);
    const task = (
      await db.query<Task>(
        "update workflow_tasks set status='running',started_at=now(),child_chat_id=$1 where status='queued' returning *",
        [id]
      )
    ).rows[0];
    const incoming = await receiveHandoff(db, await run(), task, 'Check the project', 'orchard');
    assert.equal((await cards(id)).length, 0);
    await db.query(
      "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'you','Check the project',$3::jsonb)",
      [crypto.randomUUID(), id, JSON.stringify({ handoff: incoming, internalPrompt: true })]
    );
    const [initial] = await cards(id);
    assert.equal(initial.card.brief, task.brief);
    assert.equal(initial.card.prompt, 'Check the project');
    assert.equal(initial.card.branch, 'orchard');
    return { task, card: initial.card };
  };
  const plan = await start('Plan1');
  assert.equal(plan.card.peerChatId, 'parent');
  assert.equal(plan.card.fromAgent?.name, 'Leo');
  assert.equal(plan.card.toAgent.name, 'Mira');
  await settle(db, plan.task, receipt('Agreed layout'), 'completed');
  const sent = (await cards('Plan1'))[1];
  assert.equal(sent.others_read, false);
  assert.equal(sent.card.direction, 'outgoing');
  assert.equal(sent.card.toAgent.name, 'Byte');
  const waiting = (await sidebar()).stages[1].attempts[0];
  assert.equal(waiting.taskId, sent.card.taskId);
  assert.equal(waiting.child, undefined);
  assert.equal(waiting.status, 'queued');
  for (let n = 1; n <= 4; n++) {
    const build = await start('Build' + n);
    assert.equal(build.card.attempt, n);
    if (n === 1) {
      assert.equal(build.card.summary, 'Agreed layout');
      assert.equal(build.card.peerChatId, 'Plan1');
    } else {
      assert.match(build.task.goal, /Rework pass .*fix 1 blocker/);
      assert.match(build.task.brief, /^Rework pass/);
      assert.equal(build.card.fromAgent?.name, 'Scout');
      assert.equal(build.card.peerChatId, 'Review' + (n - 1));
      assert.equal(build.card.isRework, true);
      assert.deepEqual(
        build.card.blockers?.map((f) => [f.file, f.line, f.summary]),
        [['map.ts', n - 1, 'Missing check']]
      );
      const outgoing = (await cards('Review' + (n - 1)))[1].card;
      assert.equal(outgoing.taskId, build.task.id);
      assert.deepEqual(outgoing.blockers, build.card.blockers);
    }
    const result = receipt('Layout updated', {
      checks: [{ name: 'type', passed: true, source: 'observed', detail: 'internal' }],
      findings: build.card.blockers?.map((f) => ({
        ...f,
        severity: 'blocking',
        raisedBy: [],
        resolution: { status: 'fixed' }
      }))
    });
    result.changedFiles = [{ path: 'map.ts' }];
    await settle(db, build.task, result, 'completed');
    const scout = await start('Review' + n);
    if (n > 1) {
      assert.match(scout.task.goal, /Verification pass .*verify fixes for 1 blocker/);
      assert.match(scout.task.brief, /fixed/);
      assert.deepEqual(scout.card.blockers, build.card.blockers);
    }
    assert.equal(scout.card.peerChatId, 'Build' + n);
    const sent = (await cards('Build' + n))[1].card;
    assert.equal(sent.changedFiles, 1);
    assert.deepEqual(sent.checks, { passed: 1, failed: 0 });
    assert.deepEqual(sent.checkGroups, [
      { agent: sent.fromAgent?.name, checks: [{ name: 'type', passed: true, source: 'observed' }] }
    ]);
    assert.deepEqual(scout.card.checkGroups, sent.checkGroups);
    assert.equal(sent.taskId, scout.task.id);
    await settle(
      db,
      scout.task,
      receipt('Checked', { findings: n === 4 ? [] : [{ ...finding, file: 'map.ts', line: n }] }),
      'completed'
    );
  }
  const final = await sidebar();
  assert.equal(final.runstate, 'completed');
  assert.deepEqual(
    final.stages[1].attempts.map((a) => a.child),
    ['Build1', 'Build2', 'Build3', 'Build4']
  );
  assert.equal(final.stages[1].attempts[0].taskId, sent.card.taskId);
  assert.ok(
    final.stages[1].attempts.every((a) => a.started && a.finished && a.status === 'completed')
  );
  assert.equal((await cards('Review4')).length, 1);
  await db.exec("update chats set archived_at=now() where id='Build2'");
  assert.ok(!(await sidebar()).stages[1].attempts.some((a) => a.child === 'Build2'));
});

test('a reviewer can return its own open blocker across multiple passes without nesting the ID', async () => {
  const { reviewRecords, receipt } = await import('../src/lib/server/workflows/receipt.ts');
  const reviewer = 'builtin-reviewer';
  let id = 'rename-incomplete';
  for (let n = 0; n < 4; n++) {
    const rows = reviewRecords([
      {
        reviewer,
        receipt: receipt('Reported', {
          findings: [{ id, summary: 'Missing rename', severity: 'blocking', raisedBy: [] }]
        })
      }
    ]);
    id = Array.from(rows.values())[0].id;
    assert.equal(id, 'builtin-reviewer/rename-incomplete');
  }
});
