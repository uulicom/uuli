import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, realpathSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import { useTeamGitFixture, recordPresets, scopeFor, profile } from './preset-fixture.ts';
const home = realpathSync(useThrowawayHome('parallel-presets', { scan: true, tmp: true }));
await useTeamGitFixture();
const { memory } = await import('@uuli/memory');
const { launchRevision } = await import('#lib/server/workflows/library.ts');
const { launchParallel } = await import('#lib/server/workflows/parallel.ts');
const { starterAgents } = await import('#lib/server/workflows/builtins.ts');
const agents = starterAgents([{ cli: 'codex', profileId: 'a', mode: 'ask' }], 'now');
const starts = await recordPresets();
test('parallel assignments start one parent with one approved scope and distinct roles', async () => {
  const mem = await memory();
  await mem.setSetting('access', {
    liveReads: true,
    liveWrites: true,
    agent: { cli: 'codex' },
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  const root = join(home, 'home', 'Fruit');
  mkdirSync(join(root, '.git'), { recursive: true });
  await mem.db.exec("insert into chat_folders(id,name) values ('orchard','Orchard')");
  const project = '~/Fruit';
  await mem.setSetting('folder-defaults:orchard', { project });
  const envelope = { ...scopeFor(project), approvedProviders: [{ cli: 'codex', profileId: 'a' }] };
  const tasks = ['Plant pears', 'Plant apples'].map((goal) => ({
    agentId: 'builtin-builder',
    goal,
    mode: 'ask'
  }));
  const input = {
    folder: 'orchard',
    project,
    revision: launchRevision([], agents),
    tasks,
    envelope
  };
  const launch = (changes = {}) => launchParallel({ ...input, ...changes }, agents, [profile]);
  for (const bad of [
    { envelope: undefined },
    { envelope: { ...envelope, project: { path: project, baseBranch: 'other' } } },
    { envelope: { ...envelope, posture: 'auto_worktree' } },
    { envelope: { ...envelope, approvedProviders: [{ cli: 'codex', profileId: 'other' }] } },
    { tasks: [{ ...tasks[0], mode: 'auto' }] },
    { tasks: [{ ...tasks[0], workspace: 'shared_worktree' }] }
  ])
    await assert.rejects(launch(bad));
  assert.equal(starts.length, 0);
  const { parent, batch } = await launch();
  const rows = await mem.db.query<{ id: string; playbook: string }>(
    "select r.id,payload->>'playbook' as playbook from workflow_runs r join workflow_events e on e.run_id=r.id where e.kind='preset' and r.parent_chat_id=$1 and r.batch_id=$2",
    [parent, batch]
  );
  assert.equal(rows.rows.length, 1);
  const grant = (
    await mem.db.query<{ path: string }>(
      "select stages->0->'permissions'->'envelope'->>'project' as path from workflow_runs where id=$1",
      [rows.rows[0].id]
    )
  ).rows[0];
  assert.equal(grant.path, root);
  assert.deepEqual(starts, [rows.rows[0].id]);
  const { assignments } = JSON.parse(rows.rows[0].playbook);
  assert.deepEqual(
    assignments.map((a: { goal: string }) => a.goal),
    tasks.map((t) => t.goal)
  );
  assert.notEqual(assignments[0].id, assignments[1].id);
  assert.equal((await mem.db.query('select * from workflow_tasks')).rows.length, 0);
});
