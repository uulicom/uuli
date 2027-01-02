import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { Details } from '#lib/chats/workflow-activity.ts';

useThrowawayHome('workflow-renewal', { scan: true, closeMemory: true });
const { team, access, mem, db, plan, provider } = await import('./worker-fixture.ts');
const { GET, POST } = await import('../src/routes/api/agents/+server.ts');
const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
const { restoreWorkflowInputs } = await import('#lib/server/workflows/input.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);

const details = async (task: string): Promise<Details> => {
  const url = new URL('http://localhost/api/agents?details=' + task);
  return (await GET({ url } as Parameters<typeof GET>[0])).json();
};
const resume = async (id: string, version: number, renewAccess?: unknown) => {
  const request = new Request('http://localhost/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'decide',
      decision: 'resume',
      content: '',
      id,
      version,
      renewAccess
    })
  });
  return POST({ request } as Parameters<typeof POST>[0]);
};

test('an expired project approval exposes display labels, the saved mode and limits only', async (t) => {
  const { projectFixture } = await import('./preset-fixture.ts');
  const { developerIdentity, folderKey } = await import('#lib/server/folder-defaults.ts');
  const path = projectFixture('Orchard');
  const folder = crypto.randomUUID();
  await db.query("insert into chat_folders(id,name) values ($1,'Orchard')", [folder]);
  await mem.setSetting('access', { ...access, liveWrites: true });
  t.after(async () => {
    await mem.setSetting('access', access);
  });
  const settings = {
    project: '~/Orchard',
    isolated: true,
    developer: { scope: 'folder', identity: developerIdentity(folder, path), connections: [] }
  };
  await mem.setSetting(folderKey(folder), settings);
  const project = { path, baseBranch: 'main@' + 'a'.repeat(40) };
  const run = await team(
    t,
    ['interrupted'],
    undefined,
    {
      ...plan,
      posture: 'auto_worktree',
      allowLocalPreviews: true,
      project,
      softBudget: { maxMinutes: 90, maxWorkers: 12 }
    },
    folder
  );
  const task = run.rows[0].id;
  await db.query("update workflow_runs set status='interrupted' where id=$1", [run.id]);
  assert.equal((await details(task)).renewal, undefined);
  revokeWorkerPermissions([run.parent]);
  const { renewal, stages } = await details(task);
  assert.equal(renewal?.project, 'Orchard');
  assert.equal(renewal?.base, 'main@aaaaaaaaaa');
  assert.match(renewal!.profiles[0], /^Claude/);
  const scope = stages[0].envelope;
  assert.equal(scope?.posture, 'auto_worktree');
  assert.equal(scope?.allowLocalPreviews, true);
  assert.deepEqual(scope?.softBudget, { maxMinutes: 90, maxWorkers: 12 });
  const display = JSON.stringify({ renewal, scope });
  assert(!display.includes(path));
  await mem.setSetting(folderKey(folder), { ...settings, developer: undefined });
  assert.equal((await details(task)).renewal, undefined);
  assert(!display.includes('/Users/'));
  assert(!display.includes(provider.profileId));
  await db.query('update chats set title_private=true where id=$1', [run.parent]);
  await assert.rejects(details(task), { status: 403 });
});

test('renewal requires explicit approval and leaves a pending question unanswered', async (t) => {
  const run = await team(t, ['waiting_user']);
  const task = run.rows[0].id;
  const question = 'Which audience should I write for?';
  await db.query("update workflow_runs set status='needs_user' where id=$1", [run.id]);
  await db.query('update workflow_tasks set receipt=$2 where id=$1', [
    task,
    JSON.stringify({ summary: 'The brief is ready.', guidance: question })
  ]);
  revokeWorkerPermissions([run.parent]);
  const pending = () => permitAsks().filter((p) => p.local?.workflowInput?.taskId === task);
  await restoreWorkflowInputs(db, run.id);
  assert.equal(pending().length, 0);
  const { renewal, version } = await details(task);
  assert.ok(renewal);
  for (const answer of [undefined, false, 'true'])
    await assert.rejects(resume(run.id, version, answer), { status: 409 });
  assert.equal((await resume(run.id, version, true)).status, 200);
  assert.equal((await details(task)).renewal, undefined);
  assert.equal((await run.current()).status, 'needs_user');
  assert.equal((await run.tasks())[0].status, 'waiting_user');
  assert.equal(pending().length, 1);
  assert.equal(pending()[0].questions?.[0].question, question);
  await assert.rejects(resume(run.id, version, true), { status: 409 });
});
