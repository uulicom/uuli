import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Task, Step } from '#lib/server/workflows/store-types.ts';
import type { GitSnapshot } from '#lib/server/workflows/git-handoff.ts';
const { team, step, plan, db } = await import('./worker-fixture.ts');
const { withSnapshot, insertWorker, settle, runnable, steer } =
  await import('#lib/server/workflows/runner.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { mergeInputs } = await import('#lib/server/workflows/tools.ts');
const { WorkflowError } = await import('#lib/server/workflows/errors.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { workerNotice, cancelWake } = await import('#lib/server/workflows/wakeups.ts');

// Exercise the real queue and handoff state with simulated Git responses. The
// companion native suite checks the resulting bytes, history and conflict markers.
test('1. A mixed team resolves conflicts, reworks the same copy and combines the latest snapshots', async (t) => {
  const { id, parent, run, current, tasks } = await team(t, []);
  const home = process.env.UULI_SCAN_HOME!;
  const scope = {
    ...plan,
    posture: 'ask' as const,
    project: { path: join(home, 'Orchard'), baseBranch: 'main' },
    maxConcurrency: 3
  };
  function worker(name: string, agent: string, owner?: Task) {
    const stage = step(parent, scope, name);
    stage.workers[0].id = agent;
    stage.workers[0].target.mode = 'ask';
    if (owner) {
      stage.sharedWithWorkerId = owner.id;
      stage.dependsOn = [owner.id];
      stage.workspace = { mode: 'shared_worktree', fromStageId: owner.id };
    }
    return stage;
  }
  async function start(stage: Step) {
    if (run.stages.length) delete stage.envelope;
    await insertWorker(db, run, stage);
    await db.query('update workflow_runs set stages=$2 where id=$1', [
      id,
      JSON.stringify(run.stages)
    ]);
    const peers = await tasks();
    assert.ok(
      runnable(
        run,
        peers.find((p) => p.id === stage.id)!,
        peers
      )
    );
    const chat = (await createChat({ context: 'handoff:' + parent })).id;
    return (
      await db.query<Task>(
        "update workflow_tasks set status='running',child_chat_id=$2 where id=$1 returning *",
        [stage.id, chat]
      )
    ).rows[0];
  }
  async function finish(
    task: Task,
    branch: string,
    files: string[],
    commit: string,
    conflicts?: string[]
  ) {
    const snap: GitSnapshot = {
      branch: 'uuli/fruit/' + branch,
      worktreePath: join(home, branch),
      commit: commit.repeat(40),
      diffStats: {
        files,
        added: 1,
        removed: 0,
        binary: files.filter((path) => path.endsWith('.png'))
      }
    };
    task.workspace.snapshot = snap;
    task.workspace.checkout = snap.worktreePath;
    const result: NonNullable<Task['receipt']> = receipt(
      conflicts ? 'Resolve the overlap' : 'Done'
    );
    withSnapshot(result, snap);
    if (conflicts) {
      task.workspace.conflicts = conflicts;
      result.error = new WorkflowError('git_merge_conflict').toJSON();
      result.outcome = 'failed';
    }
    await settle(db, task, result, conflicts ? 'failed' : 'completed');
    cancelWake(id);
  }
  const a = await start(worker('First draft', 'builtin-builder'));
  const b = await start(worker('Second draft', 'builtin-reviewer'));
  const c = await start(worker('Assets', 'inline-1'));
  assert.equal((await tasks()).filter((t) => t.status === 'running').length, 3);
  await Promise.all([
    finish(a, 'a', ['text.md', 'package-lock.json'], 'a'),
    finish(b, 'b', ['text.md'], 'b'),
    finish(c, 'c', ['icon.png'], 'c')
  ]);
  const inputs = mergeInputs(await tasks());
  assert.equal(inputs.length, 3);
  assert.deepEqual(JSON.parse(workerNotice(run, c)).diff.binary, 1);
  const combine = worker('Combine', 'inline-integration');
  combine.dependsOn = combine.mergeIds = inputs.map((t) => t.id);
  const merge = await start(combine);
  await finish(merge, 'integrated', ['icon.png'], 'd', ['text.md']);
  assert.equal(JSON.parse(workerNotice(run, merge)).error.code, 'git_merge_conflict');
  const resolver = await start(worker('Resolve', 'builtin-builder', merge));
  const complete = ['icon.png', 'text.md', 'package-lock.json'];
  await finish(resolver, 'integrated', complete, 'e');
  assert.equal(resolver.workspace.checkout, merge.workspace.checkout);
  const review = await start(worker('Review', 'builtin-reviewer', resolver));
  const issue = 'Fix the missing heading.';
  await settle(db, review, receipt(issue, { outcome: 'findings' }), 'completed');
  cancelWake(id);
  await steer(db, await current(), a, issue);
  const queued = (await tasks()).find((t) => t.id === a.id)!;
  assert.equal(queued.brief, issue);
  assert.equal(queued.child_chat_id, a.child_chat_id);
  assert.equal(queued.workspace.checkout, a.workspace.checkout);
  assert.equal(queued.stage_attempt, 2);
  assert.ok(runnable(run, queued, await tasks()));
  await db.query("update workflow_tasks set status='running' where id=$1", [a.id]);
  await finish(queued, 'a', ['text.md', 'package-lock.json'], 'f');
  const updated = mergeInputs(await tasks());
  assert.deepEqual(updated.map((t) => t.workspace.snapshot!.commit[0]).sort(), ['b', 'c', 'f']);
  const wave = worker('Combine fixes', 'inline-integration', merge);
  wave.mergeIds = updated.map((t) => t.id);
  wave.dependsOn = [merge.id, ...wave.mergeIds];
  const next = await start(wave);
  await finish(next, 'integrated', complete, '1');
  const final = (await tasks()).find((t) => t.id === next.id)!;
  assert.equal(final.status, 'completed');
  assert.deepEqual(final.receipt?.diff?.files, complete);
  assert.deepEqual(final.receipt?.diff?.binary, ['icon.png']);
});

test('10. Workflow failures always have a typed reason', () => {
  const root = fileURLToPath(new URL('../src/lib/server/workflows/', import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.ts')
  );
  files.push('../live/start-chats.ts');
  const bare = files.filter(
    (file) =>
      existsSync(join(root, file)) &&
      /\bthrow\s+(?:new\s+)?Error\s*\(/.test(readFileSync(join(root, file), 'utf8'))
  );
  assert.deepEqual(bare, []);
});
