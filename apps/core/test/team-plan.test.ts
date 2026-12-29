import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('team-plan', { scan: true });
const { team, step, plan } = await import('./worker-fixture.ts');
const { stepNumber } = await import('#lib/chats/workflow-paths.ts');
const { assignmentHeader } = await import('#lib/server/workflows/assignment.ts');
const { runnable } = await import('#lib/server/workflows/runner.ts');

test('parallel workers retain individual assignments and stable labels as the team grows', async (t) => {
  const { run } = await team(t, ['completed', 'running', 'running', 'running', 'queued', 'queued']);
  const [intro, one, two, three, join, review] = run.stages;
  for (const s of [one, two, three]) s.dependsOn = [intro.id];
  join.dependsOn = [one.id, two.id, three.id];
  join.integrate = true;
  review.dependsOn = [join.id];
  const labels = () => run.stages.map((_, i) => stepNumber(run.stages, i));
  assert.deepEqual(labels(), ['1', '2a', '2b', '2c', '3', '4']);
  const header = (index: number, goal: string) =>
    assignmentHeader({ ...run, current_stage_index: index }, 'Editor', goal);
  assert.match(
    header(0, 'Draft an outline'),
    /Your assignment: Draft an outline.*Starting step.*Later steps.*2a.*2b.*2c/s
  );
  assert.match(
    header(2, 'Write the second entry'),
    /Your assignment: Write the second entry.*Later steps.*3\./s
  );
  assert.match(header(4, 'Join entries'), /integration.*Preceding steps: 2a.*2b.*2c/s);
  assert.match(header(5, 'Proofread'), /Final step on this path/);
  run.stages.push({ ...step(run.parent_chat_id, plan, 'Copy edit'), dependsOn: [review.id] });
  assert.deepEqual(labels(), ['1', '2a', '2b', '2c', '3', '4', '5']);
});

test('a worker waits for explicit inputs only and a shared checkout serializes all its writers', async (t) => {
  const { run, rows } = await team(t, ['completed', 'queued', 'running', 'queued']);
  const [start, one, two, join] = run.stages;
  one.dependsOn = [start.id];
  two.dependsOn = [start.id];
  join.dependsOn = [one.id, two.id];
  assert.equal(runnable(run, rows[1], rows), true);
  assert.equal(runnable(run, rows[3], rows), false);
  one.sharedWithWorkerId = start.id;
  two.sharedWithWorkerId = start.id;
  assert.equal(runnable(run, rows[1], rows), false);
  rows[2].status = 'completed';
  assert.equal(runnable(run, rows[1], rows), true);
  rows[1].status = 'completed';
  assert.equal(runnable(run, rows[3], rows), true);
  rows[1].status = 'failed';
  assert.equal(runnable(run, rows[3], rows), false);
});
test('actual checkout identity and the approved worker cap both constrain admission', async (t) => {
  const { run, rows } = await team(t, ['running', 'running', 'queued']);
  assert.equal(runnable(run, rows[2], rows), false);
  rows[1].status = 'waiting_user';
  assert.equal(runnable(run, rows[2], rows), true);
  rows[0].workspace.checkout = rows[2].workspace.checkout = '/isolated/draft';
  assert.equal(runnable(run, rows[2], rows), false);
});
