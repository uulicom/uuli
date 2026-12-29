import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';
import { Memory } from '@uuli/memory';
import { amend, previewAmend, type Change } from '#lib/server/workflows/amend.ts';
import {
  decide,
  enqueue,
  locked,
  settle,
  type Step,
  type Task
} from '#lib/server/workflows/engine.ts';
import { receipt } from '#lib/server/workflows/receipt.ts';
import { concurrentReaders, pathProblem } from '#lib/chats/workflow-paths.ts';

function step(id: string, role: Step['role'], dependsOn?: string[], fromStageId?: string): Step {
  return {
    id,
    name: id,
    role,
    agentId: id,
    goal: 'Complete ' + id,
    briefTemplate: '',
    dependsOn,
    interaction: 'autonomous',
    gate: 'auto',
    parallelism: 'single',
    workspace: fromStageId ? { mode: 'shared_worktree', fromStageId } : { mode: 'new_worktree' },
    workers: [
      {
        id,
        instructions: 'Only your assignment',
        target: { profileId: 'fixture', cli: 'codex', mode: role === 'build' ? 'auto' : 'plan' }
      }
    ]
  };
}
const mem = await Memory.temporary();
after(() => mem.close());
async function fixture(t: TestContext, stages: Step[]) {
  const { db } = mem;
  t.after(async () => {
    await db.exec("delete from chats where id='parent'");
  });
  await db.exec("insert into chats(id,title) values ('parent','Orchard')");
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values('run','parent','Orchard','draft',$1)",
    [JSON.stringify(stages)]
  );
  await db.transaction(async (tx) => enqueue(tx, (await locked(tx, 'run'))!, 0));
  const current = async () => (await locked(db, 'run'))!;
  const apply = (change: Change, worker?: Step['workers'][number]) =>
    db.transaction(async (tx) => amend(tx, (await locked(tx, 'run'))!, change, worker));
  const edit = async (change: Change, worker?: Step['workers'][number]) => {
    const result = await apply(change, worker);
    if ('error' in result) assert.fail(result.error);
    return result;
  };
  const take = async () =>
    (
      await db.query<Task>(
        "update workflow_tasks set status='running' where run_id='run' and status='queued' returning *"
      )
    ).rows;
  const finish = (task: Task, message = task.stage_id) =>
    settle(db, task, receipt(message), 'completed');
  return { db, current, apply, edit, take, finish };
}
const summary = {
  op: 'append',
  agentId: 'plan',
  goal: 'Deliver a concise project summary',
  name: 'Documentation'
} as const;
test('add a parallel specialist during review and join exactly once despite out-of-order results', async (t) => {
  const { db, current, edit, apply, take, finish } = await fixture(t, [
    step('plan', 'plan', []),
    step('write', 'build', ['plan']),
    step('audit', 'review', ['write'], 'write')
  ]);
  await finish((await take())[0]);
  await finish((await take())[0]);
  const [review] = await take();
  const stale = await current();
  const specialist = {
    ...step('guest', 'build').workers[0],
    standIn: { id: 'guest', name: 'Lou', icon: 'portrait:pm', specialty: 'Accessibility' }
  };
  const extra = await edit(
    { op: 'parallel', stepId: 'audit', name: 'Keyboard navigation', goal: 'Check the tab order' },
    specialist
  );
  const [side] = await take();
  assert.equal(side.stage_id, extra.stepId);
  assert.equal(side.target.mode, 'plan');
  assert.equal(side.workspace.fromStageId, 'write');
  assert.equal(extra.stages[3].workers[0].standIn?.name, 'Lou');
  assert.deepEqual(concurrentReaders(extra.stages), new Set(['audit', side.stage_id]));
  assert.ok('error' in (await db.transaction((tx) => amend(tx, stale, summary))));
  assert.ok('error' in (await apply({ op: 'remove', stepId: 'audit' })));
  assert.ok('error' in (await apply({ op: 'replace', stepId: side.stage_id, name: 'renamed' })));
  const docs = await edit(summary);
  await finish(side, 'Tab order passes');
  assert.deepEqual(await take(), []);
  await Promise.all([finish(review, 'General review passes'), finish(review, 'Duplicate')]);
  const joined = await take();
  assert.equal(joined.length, 1);
  assert.match(joined[0].brief, /Tab order passes/);
  assert.match(joined[0].brief, /General review passes/);
  assert.equal(joined[0].workspace.fromStageId, 'audit');
  await finish(joined[0]);
  const [last] = await take();
  assert.equal(last.stage_id, docs.stepId);
  await finish(last);
  assert.equal((await current()).status, 'completed');
  assert.ok('error' in (await apply(summary)));
  assert.equal(
    (await db.query("select id from workflow_events where kind='parent_summary'")).rows.length,
    1
  );
});
test('append a whole batch while the first planner runs, or reject it without partial work', async (t) => {
  const first = step('discover', 'pm', []);
  const build = { ...step('make', 'build', ['discover']), forEach: { max: 5, concurrency: 2 } };
  const combine = { ...step('combine', 'build', ['make']), integrate: true };
  const review = step('audit', 'review', ['combine'], 'combine');
  const { db, current, apply, edit, take } = await fixture(t, [first, build, combine, review]);
  const [active] = await take();
  const change = {
    op: 'extend',
    name: 'Design options',
    goal: 'Plan each option',
    batch: {
      build: 'Build the option',
      combine: 'Combine options',
      review: 'Check the final result',
      max: 5,
      concurrency: 2
    }
  } as const;
  const guest = {
    ...step('guest', 'plan').workers[0],
    standIn: { id: 'guest', name: 'Robin', icon: 'portrait:pm', specialty: 'Design' }
  };
  const snapshot = await current();
  for (const bad of [{ concurrency: 6 }, { builderStepId: 'combine' }, { max: 100 }])
    assert.ok('error' in (await apply({ ...change, batch: { ...change.batch, ...bad } }, guest)));
  assert.deepEqual((await current()).stages, snapshot.stages);
  const result = await edit(change, guest);
  const [designer, builders, integrator, check] = result.stages.slice(4);
  assert.equal(designer.workers[0].target.mode, 'plan');
  assert.equal(designer.workspace.fromStageId, 'audit');
  assert.equal(builders.seedFrom, 'combine');
  assert.equal(integrator.seedFrom, 'combine');
  assert.deepEqual(builders.workers, build.workers);
  assert.deepEqual(builders.forEach, { max: 5, concurrency: 2 });
  assert.deepEqual(check.dependsOn, [integrator.id]);
  assert.equal(check.workspace.fromStageId, integrator.id);
  assert.deepEqual(await take(), []);
  assert.ok('error' in (await db.transaction((tx) => amend(tx, snapshot, change, guest))));
  await settle(
    db,
    active,
    receipt('Ready', { items: [{ title: 'First', brief: 'Build this' }] }),
    'completed'
  );
  assert.equal((await take()).length, 1);
  assert.equal((await current()).stages.length, 8);
});
test('a middle review redirects later work to the revised checkout and receipt', async (t) => {
  const stages = [
    step('plan', 'plan', []),
    step('write', 'build', ['plan']),
    { ...step('combine', 'build', ['write']), integrate: true },
    { ...step('audit', 'review', ['combine'], 'combine'), revisions: 1 }
  ];
  const { current, db, take, finish, edit } = await fixture(t, stages);
  const docs = await edit({ ...summary, filesFrom: 'audit' });
  assert.equal(pathProblem(docs.stages), '');
  for (const id of ['plan', 'write', 'combine']) {
    const [task] = await take();
    assert.equal(task.stage_id, id);
    await finish(task);
  }
  const [review] = await take();
  const issue = {
    severity: 'blocking' as const,
    summary: 'Incorrect amount',
    owner: 'write',
    id: 'round',
    raisedBy: []
  };
  await settle(
    db,
    review,
    receipt('Rejected', { outcome: 'findings', findings: [issue] }),
    'waiting_user'
  );
  const pending = await current();
  const final = pending.stages.at(-1)!;
  const followUp = pending.stages.at(-2)!;
  assert.equal(final.id, docs.stepId);
  assert.deepEqual(final.dependsOn, [followUp.id]);
  assert.equal(final.workspace.fromStageId, followUp.id);
  assert.equal(followUp.revisions, 0);
  const fixes = await take();
  assert.equal(fixes.length, 1);
  assert.match(fixes[0].stage_id, /^fix-/);
  await settle(
    db,
    fixes[0],
    receipt('Corrected', {
      findings: [{ ...issue, resolution: { status: 'fixed', note: 'Valid amount' } }]
    }),
    'completed'
  );
  await finish((await take())[0]);
  const [next] = await take();
  assert.equal(next.stage_id, followUp.id);
  await finish(next, 'Revised amount verified');
  const [last] = await take();
  assert.equal(last.workspace.fromStageId, followUp.id);
  assert.match(last.brief, /Revised amount verified/);
  assert.doesNotMatch(last.brief, /Rejected/);
  await finish(last);
  assert.equal((await current()).status, 'completed');
});
test('preview is read-only, pending edits preserve earlier work, invalid changes leave no trace', async (t) => {
  const stages = [
    step('plan', 'pm', []),
    step('write', 'build', ['plan']),
    step('audit', 'review', ['write'], 'write')
  ];
  const { db, current, apply, edit, take, finish } = await fixture(t, stages);
  const before = await current();
  const preview = await previewAmend(db, before, summary);
  assert.ok('stages' in preview);
  for (const c of [
    { op: 'remove', stepId: 'audit' },
    { op: 'remove', stepId: 'write' },
    { op: 'replace', stepId: 'audit', goal: 'Do something else' },
    { op: 'rewire', stepId: 'write', after: ['audit'] },
    { op: 'rewire', stepId: 'audit', after: ['unknown'] },
    { ...summary, agentId: 'outsider' },
    { ...summary, filesFrom: 'plan' },
    { ...summary, mode: 'auto' },
    { ...summary, op: 'parallel', stepId: 'audit', agentId: 'write', filesFrom: 'write' }
  ] as Change[])
    assert.ok('error' in (await apply(c)), JSON.stringify(c));
  assert.deepEqual(await current(), before);
  const insert = await edit({ ...summary, op: 'insert', stepId: 'write' });
  assert.deepEqual(insert.stages.at(-2)?.dependsOn, ['plan', insert.stepId]);
  const swapped = await edit({
    op: 'replace',
    stepId: insert.stepId,
    agentId: 'audit',
    name: 'Research'
  });
  assert.equal(swapped.stages[1].workers[0].id, 'audit');
  const linked = await edit({ op: 'rewire', stepId: 'write', after: [insert.stepId] });
  assert.deepEqual(linked.stages[2].dependsOn, [insert.stepId]);
  const removed = await edit({ op: 'remove', stepId: insert.stepId });
  assert.deepEqual(removed.stages, before.stages);
  const [started] = await take();
  await finish(started);
  assert.equal((await take())[0].stage_id, 'write');
});
test('sequential additions preserve pause gates and do not bypass an existing review loop', async (t) => {
  const stages = [
    step('plan', 'pm'),
    step('write', 'build'),
    {
      ...step('audit', 'review', undefined, 'write'),
      gate: 'pause' as const,
      loop: { on: 'blocking_findings' as const, backToStageId: 'write' }
    }
  ];
  const { db, current, edit, take, finish, apply } = await fixture(t, stages);
  const last = await edit(summary);
  assert.equal(last.stages[0].dependsOn, undefined);
  assert.ok('error' in (await apply({ ...summary, op: 'parallel', stepId: 'audit' })));
  for (let i = 0; i < 3; i++) await finish((await take())[0]);
  const gate = await current();
  assert.equal(gate.status, 'waiting_gate');
  assert.deepEqual(await take(), []);
  await decide(db, 'run', gate.version, 'advance', '');
  const [added] = await take();
  assert.equal(added.stage_id, last.stepId);
  assert.equal(added.workspace.fromStageId, 'audit');
  await finish(added);
  assert.equal((await current()).status, 'completed');
});
test('a results-only chain stays read-only with no permission borrowing', async (t) => {
  const { edit, apply } = await fixture(t, [{ ...step('plan', 'pm', []), resultsOnly: true }]);
  const result = await edit(summary);
  assert.equal(result.stages[1].resultsOnly, true);
  assert.equal(result.stages[1].workspace.mode, 'new_worktree');
  assert.equal(result.stages[1].permissions, undefined);
  assert.ok('error' in (await apply({ ...summary, role: 'build' })));
  assert.ok('error' in (await apply({ ...summary, filesFrom: result.stepId })));
});
test('an extra implementation branch feeds an existing integration and waits for every worker', async (t) => {
  const stages = [
    step('plan', 'plan', []),
    step('write', 'build', ['plan']),
    { ...step('combine', 'build', ['write']), integrate: true },
    { ...step('audit', 'review', ['combine'], 'combine'), revisions: 1 }
  ];
  const { take, finish, edit, apply } = await fixture(t, stages);
  await finish((await take())[0]);
  const [builder] = await take();
  const branch = await edit({
    op: 'parallel',
    stepId: 'write',
    name: 'Add help page',
    agentId: 'write',
    role: 'build',
    goal: 'Add the separate help page.'
  });
  const [extra] = await take();
  assert.equal(extra.stage_id, branch.stepId);
  assert.equal(extra.workspace.mode, 'new_worktree');
  assert.equal(extra.target.mode, 'auto');
  assert.ok('error' in (await apply({ ...summary, op: 'parallel', stepId: 'write' })));
  await finish(builder, 'Base feature');
  assert.deepEqual(await take(), []);
  const added = await edit({ ...summary, op: 'insert', stepId: 'audit', role: 'verify' });
  await finish(extra, 'Help page');
  const [combined] = await take();
  assert.equal(combined.stage_id, 'combine');
  assert.match(combined.brief, /Base feature/);
  assert.match(combined.brief, /Help page/);
  await finish(combined);
  const [check] = await take();
  assert.equal(check.stage_id, added.stepId);
  assert.equal(check.workspace.fromStageId, 'combine');
  await finish(check, 'Before the review');
  const [review] = await take();
  assert.equal(review.stage_id, 'audit');
  assert.equal(review.workspace.fromStageId, 'combine');
  assert.match(review.brief, /Before the review/);
});
test('rewiring preserves required pauses and review inputs', async (t) => {
  const { apply, edit } = await fixture(t, [
    step('plan', 'plan', []),
    { ...step('gate', 'pm', ['plan']), gate: 'pause' },
    step('left', 'build', ['gate']),
    step('right', 'build', ['gate']),
    step('audit', 'review', ['left', 'right'])
  ]);
  assert.ok('error' in (await apply({ op: 'rewire', stepId: 'right', after: ['plan'] })));
  await edit({ op: 'rewire', stepId: 'right', after: ['left'] });
  assert.ok('error' in (await apply({ op: 'rewire', stepId: 'audit', after: ['left'] })));
});
test('a simple linear workflow can gain a branch while its first worker runs', async (t) => {
  const { edit, take, finish } = await fixture(t, [
    step('plan', 'plan'),
    step('write', 'build'),
    step('audit', 'review', undefined, 'write')
  ]);
  const [plan] = await take();
  const branch = await edit({ ...summary, op: 'parallel', stepId: 'write' });
  await finish(plan);
  const workers = await take();
  assert.deepEqual(new Set(workers.map((w) => w.stage_id)), new Set(['write', branch.stepId]));
  await finish(workers[1]);
  assert.deepEqual(await take(), []);
  await finish(workers[0]);
  const [review] = await take();
  assert.equal(review.stage_id, 'audit');
  assert.equal(review.workspace.fromStageId, 'write');
});
test('extension at a final gate preserves the pause and reports the new result once', async (t) => {
  const { db, current, take, finish, edit } = await fixture(t, [
    { ...step('plan', 'plan', []), gate: 'pause' }
  ]);
  await finish((await take())[0]);
  const old = await current();
  assert.equal(old.status, 'waiting_gate');
  await db.exec(
    `update workflow_events set payload=payload||'{"state":"posted"}'::jsonb where kind='parent_summary'`
  );
  const follow = await edit(summary);
  assert.deepEqual(await take(), []);
  const now = await current();
  assert.equal(now.status, 'waiting_gate');
  assert.equal(await decide(db, 'run', old.version, 'advance', ''), false);
  assert.equal(await decide(db, 'run', now.version, 'advance', ''), true);
  const [last] = await take();
  assert.equal(last.stage_id, follow.stepId);
  await finish(last);
  assert.equal(
    (
      await db.query(
        "select id from workflow_events where kind='parent_summary' and payload->>'state'='pending'"
      )
    ).rows.length,
    1
  );
  assert.equal(
    (
      await db.query(
        "select id from workflow_events where kind='parent_summary' and payload ? 'superseded'"
      )
    ).rows.length,
    1
  );
});
