import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { join } from 'node:path';
import { Memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import type { Run, Step, Task } from '#lib/server/workflows/engine.ts';

const tree = {
  folder: '/demo/copy',
  source: '/demo/project',
  common: '/demo/project/.git',
  branch: 'joined',
  initial: 'base'
};
const scope = { tree, chat: 'fix', session: 'linked', signal: new AbortController().signal };
const set = { chat: scope.chat, workerTask: 'fix', sessionId: scope.session, folder: tree.folder };
const file = 'view.js';
const write = {
  id: 'one',
  chat: scope.chat,
  path: join(tree.folder, file),
  kind: 'edit',
  done: true,
  ok: true,
  before: 'approved',
  after: 'updated'
};
const writes: (typeof write)[] = [];
const files = new Map([[file, 'approved']]);
mock.module('#lib/server/folder-defaults.ts', {
  exports: { treeKey: (id: string) => 'chat-worktree:' + id }
});
mock.module('#lib/server/live/changes.ts', { exports: { getSet: () => set } });
mock.module('#lib/server/live/journal.ts', {
  exports: { steps: () => writes, hashOf: (value: string) => value }
});
mock.module('#lib/server/live/session.ts', {
  exports: { sessionOf: () => ({ id: scope.session }) }
});
mock.module('#lib/server/live/worktree.ts', {
  exports: { linked: () => true, inspectProjectGit: async () => null }
});
mock.module('#lib/server/workflows/integration.ts', {
  exports: { capture: async () => ({ files: new Map(files), seal: JSON.stringify([...files]) }) }
});
const { sharedOrigin, startContinuation, advanceContinuation } =
  await import('#lib/server/workflows/continuation.ts');

function step(id: string, fromStageId?: string) {
  return {
    id,
    project: tree.source,
    dependsOn: fromStageId ? [fromStageId] : [],
    workspace: fromStageId ? { mode: 'shared_worktree', fromStageId } : { mode: 'new_worktree' }
  } as Step;
}

test('only explicit checkout dependencies trace back to the integration', () => {
  const origin = { ...step('join'), integrate: true };
  const reader = step('read', 'join');
  const fix = step('fix', 'read');
  const stages = [origin, reader, fix];
  assert.equal(sharedOrigin(stages, fix), origin);
  assert.equal(sharedOrigin([origin, fix, reader], fix), undefined);
  assert.equal(sharedOrigin([origin, { ...reader, dependsOn: [] }, fix], fix), undefined);
  assert.equal(sharedOrigin([origin, { ...reader, project: 'other' }, fix], fix), undefined);
});

test('a changed start, unverified edits or a queued consumer keep the original seal', async (t) => {
  const mem = await Memory.temporary();
  t.after(() => mem.close());
  const db = mem.db;
  const access = { liveReads: true, liveWrites: true } as AccessChoice;
  const origin = { ...step('join'), integrate: true };
  const fix = step('fix', 'join');
  const seed = { ...step('next'), seedFrom: origin.id, dependsOn: ['fix'] };
  const run = { id: 'run', parent_chat_id: 'parent', stages: [origin, fix, seed] } as Run;
  await db.exec(`insert into chats(id,title,context) values ('parent','Demo',null),('join','Join','handoff:parent'),('fix','Fix','handoff:parent');
    insert into workflow_runs(id,parent_chat_id,title,status,stages) values ('run','parent','Demo','running','[]')`);
  await mem.setSetting('chat-worktree:join', tree);
  const seal = JSON.stringify([...files]);
  async function add(stage: Step, status: string) {
    return (
      await db.query<Task>(
        `insert into workflow_tasks(id,run_id,stage_id,child_chat_id,title,brief,target,workspace,status)
       values($1,'run',$1,$2,'Demo','Task','{"mode":"auto"}',$3,$4) returning *`,
        [
          stage.id,
          stage === seed ? null : stage.id,
          JSON.stringify({
            ...stage.workspace,
            checkout: tree.folder,
            ...(stage === origin && { integrated: true, seal })
          }),
          status
        ]
      )
    ).rows[0];
  }
  await add(origin, 'completed');
  const task = await add(fix, 'running');
  const start = () => startContinuation(db, run, task, scope, access);
  files.set(file, 'unrelated');
  assert.equal(await start(), undefined);
  files.set(file, 'approved');
  const finish = await start();
  assert.ok(finish);
  assert.equal(await finish(access), undefined);
  files.set(file, 'updated');
  assert.equal(await finish(access), undefined);
  writes.push({ ...write, before: 'unrelated' });
  assert.equal(await finish(access), undefined);
  writes[0] = write;
  files.set('outside.js', 'unrelated');
  assert.equal(await finish(access), undefined);
  files.delete('outside.js');
  assert.equal(await finish({ ...access, privateMode: true }), undefined);
  const verified = await finish(access);
  assert.ok(verified);
  await add(seed, 'queued');
  assert.equal(await start(), undefined);
  await db.exec("update workflow_tasks set status='completed' where id='fix'");
  await advanceContinuation(db, run, task, verified);
  const result = (await db.query<Task>("select * from workflow_tasks where id='join'")).rows[0];
  assert.equal(result.workspace.seal, seal);
  assert.equal(result.workspace.continuationSeal, undefined);
});
