import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Run, Task } from '#lib/server/workflows/engine.ts';
import { useThrowawayHome } from './home.ts';
const home = join(useThrowawayHome('manage-handoffs', { scan: true }), 'home');
const { fakeCli } = await import('./fake-cli.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
useCliRunner(fakeCli(() => ({ text: 'Reviewed.' })).runner);
const { memory } = await import('@uuli/memory');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { manageHandoffs } = await import('#lib/server/workflows/orchestrate.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { answerPermit, permitAsks } = await import('#lib/server/ai/permits.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { developerIdentity, folderKey } = await import('#lib/server/folder-defaults.ts');
const { idOf } = await import('#lib/server/chat-models.ts');
const mem = await memory();
const { db } = mem;
const agent = { cli: 'codex' as const, profileDir: join(home, '.codex') };
const access = {
  agent,
  liveReads: true,
  liveWrites: true,
  aiReadsText: true,
  sources: {},
  folders: []
};
const project = '~/Code/orchard';
const repo = join(realpathSync(home), 'Code', 'orchard');
mkdirSync(repo, { recursive: true });
mkdirSync(agent.profileDir, { mode: 0o700 });
writeFileSync(join(agent.profileDir, 'config.toml'), '');
mkdirSync(join(home, '.local', 'bin'), { recursive: true });
writeFileSync(join(home, '.local', 'bin', 'codex'), '', { mode: 0o700 });
process.env.PATH = join(home, '.local', 'bin') + ':' + process.env.PATH;
const git = (...args: string[]) =>
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=user@example.invalid',
    '-c',
    'commit.gpgsign=false',
    ...args
  ]);
git('init', '-qb', 'main');
writeFileSync(join(repo, 'main.ts'), 'export const orchards = [];');
git('add', 'main.ts');
git('commit', '--allow-empty', '-qm', 'Fixture');
await mem.setSetting('access', access);
const folder = (await createFolder('Orchard'))!.id;
await mem.setSetting(folderKey(folder), {
  project,
  isolated: true,
  developer: { scope: 'folder', identity: developerIdentity(folder, repo), connections: [] }
});
const target = { cli: 'codex', profileId: idOf(agent), mode: 'ask' };
async function fixture(status = 'running', settings = {}) {
  const parent = randomUUID();
  await db.query("insert into chats(id,title,folder_id) values($1,'Parent',$2)", [parent, folder]);
  async function add(opts = {}) {
    const id = randomUUID();
    const stages = ['build', 'review'].map((role) => ({
      role,
      id: role,
      name: role,
      goal: 'Complete stage',
      briefTemplate: 'Review this',
      project,
      workspace: { mode: 'new_worktree' },
      workers: [{ id: 'builder', target, instructions: '' }],
      ...settings,
      ...opts
    }));
    await db.query(
      `insert into workflow_runs(id,title,parent_chat_id,folder_id,status,stages)
    values($1,'Create orchard',$2,$3,$4,$5)`,
      [id, parent, folder, status, JSON.stringify(stages)]
    );
    return id;
  }
  const id = await add();
  return { parent, id, add };
}
async function read(id: string) {
  return (await db.query<Run>('select * from workflow_runs where id=$1', [id])).rows[0];
}
function start(chat: string, question = 'Please manage my workers') {
  const turn = openTurn({ agent, access, chat, question, firstLine: 1, now: new Date() })!;
  turn.handoffParent = true;
  return turn;
}
async function card(chat: string) {
  for (let n = 0; n < 200; n++) {
    const cards = permitAsks().filter((c) => c.chat === chat);
    if (cards.length) {
      assert.equal(cards.length, 1);
      return cards[0];
    }
    await delay(10);
  }
  throw Error('No approval card');
}
async function tools(chat: string) {
  const turn = start(chat);
  try {
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local?scope=other', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      })
    );
    return (await response.json()).result.tools.some(
      (t: { name: string }) => t.name === 'manage_handoffs'
    );
  } finally {
    closeTurn(turn);
  }
}
const grant = {
  action: 'grant_permissions',
  scope: 'all',
  permissions: { autoSave: true, commands: true, commandPrefixes: ['node --test'] },
  reason: 'Change source and test it.'
};
test('only a real parent can manage runs, with no cross-parent control', async () => {
  const a = await fixture();
  const b = await fixture();
  assert.ok(await tools(a.parent));
  await db.query('update chats set context=$2 where id=$1', [b.parent, 'handoff:' + a.parent]);
  assert.equal(await tools(b.parent), false);
  const turn = start(a.parent, 'stop all workers');
  for (const input of [
    grant,
    { action: 'stop', because: 'stop all workers' },
    { action: 'set_mode', mode: 'auto' }
  ]) {
    const out = await manageHandoffs(turn, { ...input, scope: 'runs', runIds: [a.id, b.id] });
    assert.equal(out.actionOutcome, undefined);
  }
  assert.equal((await read(b.id)).status, 'running');
  assert.equal((await read(a.id)).status, 'running');
  closeTurn(turn);
});
test('a Team chat request can only stop its own run even in a shared parent', async () => {
  const { parent, id, add } = await fixture('running', { dependsOn: [] });
  const sibling = await add();
  const turn = start(parent, 'Stop the team chat');
  turn.teamRun = id;
  const stop = { action: 'stop', because: 'Stop the team chat' };
  try {
    const wrong = await manageHandoffs(turn, { ...stop, scope: 'runs', runIds: [sibling] });
    assert.equal(wrong.actionOutcome, undefined);
    assert.equal((await read(id)).status, 'running');
    assert.equal(
      (await manageHandoffs(turn, { ...stop, scope: 'current' })).actionOutcome,
      'changed'
    );
    assert.equal((await read(id)).status, 'cancelled');
    assert.equal((await read(sibling)).status, 'running');
  } finally {
    closeTurn(turn);
  }
});
test('Stop the team chat targets only the single active run in this parent', async () => {
  const { parent, id, add } = await fixture('running', { dependsOn: [] });
  const other = await fixture();
  const turn = start(parent, 'Stop the team chat');
  const stop = { action: 'stop', scope: 'current', because: 'Stop the team chat' };
  try {
    const sibling = await add();
    assert.equal((await manageHandoffs(turn, stop)).actionOutcome, undefined);
    assert.equal((await read(id)).status, 'running');
    assert.equal((await read(sibling)).status, 'running');
    await db.query("update workflow_runs set status='completed' where id=$1", [sibling]);
    assert.equal((await manageHandoffs(turn, stop)).actionOutcome, 'changed');
    assert.equal((await read(id)).status, 'cancelled');
    assert.equal((await read(other.id)).status, 'running');
    assert.equal((await manageHandoffs(turn, stop)).actionOutcome, undefined);
  } finally {
    closeTurn(turn);
  }
});
test('quoted or negated stop requests need approval. Direct requests stop one or all', async () => {
  const { parent, id, add } = await fixture();
  const second = await add();
  for (const question of ['Don’t stop all workers', 'They said “stop all workers”']) {
    const turn = start(parent, question);
    const pending = manageHandoffs(turn, {
      action: 'stop',
      scope: 'all',
      because: 'stop all workers'
    });
    const c = await card(parent);
    answerPermit(c.id, c.code, false);
    await pending;
    closeTurn(turn);
  }
  const turn = start(parent, 'stop the first worker and then stop all workers');
  await manageHandoffs(turn, {
    action: 'stop',
    scope: 'runs',
    runIds: [id],
    because: 'stop the first worker'
  });
  assert.equal((await read(id)).status, 'cancelled');
  assert.equal((await read(second)).status, 'running');
  await manageHandoffs(turn, { action: 'stop', scope: 'all', because: 'stop all workers' });
  assert.equal((await read(second)).status, 'cancelled');
  closeTurn(turn);
});
test('one scoped approval covers every eligible stage. Invalid commands and stale reviews fail closed', async () => {
  const { parent, id, add } = await fixture();
  const next = await add();
  const turn = start(parent);
  const bad = await manageHandoffs(turn, {
    ...grant,
    permissions: { commands: true, commandPrefixes: ['npm test; env'] }
  });
  assert.equal(bad.actionOutcome, undefined);
  const denied = manageHandoffs(turn, grant);
  const c = await card(parent);
  assert.equal(c.local?.orchestration?.runs.length, 2);
  assert.deepEqual(c.local?.orchestration?.permissions, grant.permissions);
  assert.equal((await read(id)).stages[0].permissions, undefined);
  await db.query('update workflow_runs set version=version+1 where id=$1', [next]);
  answerPermit(c.id, c.code, true);
  await denied;
  assert.equal((await read(id)).stages[0].permissions, undefined);
  const yes = manageHandoffs(turn, grant);
  const approval = await card(parent);
  answerPermit(approval.id, approval.code, true);
  assert.equal((await yes).actionOutcome, 'changed');
  for (const key of [id, next])
    for (const s of (await read(key)).stages)
      assert.deepEqual(s.permissions?.commandPrefixes, ['node --test']);
  closeTurn(turn);
});
test('Auto checks isolation, provider support and Developer Mode and lists skipped runs', async () => {
  const { parent, id, add } = await fixture();
  const skipped = await Promise.all([
    add({ project: '~/other' }),
    add({ workspace: { mode: 'attach_pr_or_branch' } }),
    add({ workers: [{ id: 'guest', target: { cli: 'other' } }] })
  ]);
  const turn = start(parent);
  const pending = manageHandoffs(turn, { action: 'set_mode', mode: 'auto', scope: 'all' });
  const c = await card(parent);
  assert.equal(c.local?.orchestration?.runs.filter((r) => r.skip).length, 3);
  answerPermit(c.id, c.code, true);
  const response = await pending;
  assert.equal(response.actionOutcome, 'changed', JSON.stringify(response));
  assert.ok((await read(id)).stages.every((s) => s.workers[0].target.mode === 'auto'));
  for (const key of skipped) assert.equal((await read(key)).version, 1);
  closeTurn(turn);
});

async function task(id: string, parent: string, status: string, checkout?: string, child?: string) {
  return (
    await db.query<Task>(
      `insert into workflow_tasks(id,run_id,stage_id,agent_id,child_chat_id,title,brief,target,workspace,status)
 values($1,$2,'build','builder',$3,$4,'Task',$5,$6,$7) returning *`,
      [
        randomUUID(),
        id,
        child ?? null,
        parent,
        JSON.stringify(target),
        JSON.stringify({ mode: 'new_worktree', checkout }),
        status
      ]
    )
  ).rows[0];
}
test(
  'scoped grants resume an exact command and ordinary pending file without persisting session rights',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { beginWork } = await import('#lib/server/live/worktree.ts');
    const { sessionOf, restrictWorkerSession } = await import('#lib/server/live/session.ts');
    const { approveCommands } = await import('#lib/server/live/command-access.ts');
    const { writeFile } = await import('#lib/server/live/writes.ts');
    const { parent, id } = await fixture();
    const child = randomUUID();
    await db.query("insert into chats(id,title,folder_id,context) values($1,'Child',$2,$3)", [
      child,
      folder,
      'handoff:' + parent
    ]);
    const made = await beginWork(child, repo, 'head', undefined, false);
    assert.ok(made.ok, made.ok ? '' : made.message);
    const s = made.session;
    assert.ok(restrictWorkerSession(child, s.id));
    const t = await task(id, parent, 'running', s.folder, child);
    const controller = new AbortController();
    workers.set(child, { task: t, run: await read(id), controller, turnSession: s.id });
    const turn = start(parent);
    const w = start(child);
    w.write!.onChange = () => {};
    try {
      const response = await writeFile(w, join(s.folder, 'form.ts'), 'export const form = true;');
      assert.ok(response.review, JSON.stringify(response));
      const reviewed = response.review();
      const command = approveCommands(
        child,
        s,
        controller.signal,
        () => assert.fail(),
        'node --test'
      );
      const original = await card(child);
      const pending = manageHandoffs(turn, grant);
      const c = await card(parent);
      answerPermit(c.id, c.code, true);
      const approved = await pending;
      assert.equal(approved.actionOutcome, 'changed', JSON.stringify(approved));
      assert.equal(await command, true);
      assert.equal((await reviewed)?.appliedFile, true);
      assert.ok(!answerPermit(original.id, original.code, true));
      assert.equal(sessionOf(child)?.commandsFine, false);
      assert.equal(sessionOf(child)?.fileSaving, 'review');
      const outside = approveCommands(
        child,
        s,
        controller.signal,
        () => assert.fail(),
        'npm run test'
      );
      const ask = await card(child);
      answerPermit(ask.id, ask.code, false);
      assert.equal(await outside, false);
    } finally {
      controller.abort();
      workers.delete(child);
      closeTurn(turn);
      closeTurn(w);
    }
  }
);
test('broadcast requires a current quote and exact approval, and targets the active worker', async () => {
  const { id, parent } = await fixture();
  const child = randomUUID();
  await db.query("insert into chats(id,title,folder_id,context) values($1,'Child',$2,$3)", [
    child,
    folder,
    'handoff:' + parent
  ]);
  const t = await task(id, parent, 'running', undefined, child);
  const controller = new AbortController();
  const sent: string[] = [];
  workers.set(child, {
    task: t,
    run: await read(id),
    controller,
    steer: async (text) => {
      sent.push(text);
      return 'sent';
    }
  });
  const turn = start(parent, 'Tell all workers to use node');
  const input = { action: 'broadcast', scope: 'all', message: 'Use node' };
  try {
    await manageHandoffs(turn, { ...input, because: 'not my request' });
    assert.deepEqual(sent, []);
    const pending = manageHandoffs(turn, { ...input, because: 'Tell all workers' });
    const c = await card(parent);
    assert.equal(c.local?.orchestration?.guidance, input.message);
    answerPermit(c.id, c.code, true);
    assert.equal((await pending).actionOutcome, 'changed');
    assert.deepEqual(sent, [input.message]);
  } finally {
    controller.abort();
    workers.delete(child);
    closeTurn(turn);
  }
});
test('retry, gate advances and worker swaps cannot proceed on a declined card', async () => {
  for (const action of ['retry', 'advance_gate', 'swap_worker']) {
    const { id, parent } = await fixture(action === 'advance_gate' ? 'waiting_gate' : 'failed');
    if (action !== 'advance_gate') await task(id, parent, 'failed');
    const turn = start(parent);
    try {
      const pending = manageHandoffs(turn, {
        action,
        scope: 'runs',
        runIds: [id],
        ...(action === 'swap_worker' ? { provider: 'codex' } : {})
      });
      const c = await card(parent);
      assert.equal(c.local?.orchestration?.action, action);
      answerPermit(c.id, c.code, false);
      await pending;
      assert.equal((await read(id)).version, 1);
    } finally {
      closeTurn(turn);
    }
  }
});

test('approved retries, gate advances and model changes only queue the reviewed work', async () => {
  // Keep admission closed so no provider can run in this database test.
  await mem.setSetting('maxConcurrentWorkers', 0);
  for (const action of ['retry', 'advance_gate', 'swap_worker']) {
    const { id, parent } = await fixture(action === 'advance_gate' ? 'waiting_gate' : 'failed');
    if (action !== 'advance_gate') await task(id, parent, 'failed');
    if (action === 'swap_worker')
      await db.query(
        `update workflow_tasks set target='{"cli":"claude","mode":"plan"}' where run_id=$1`,
        [id]
      );
    const turn = start(parent);
    try {
      const pending = manageHandoffs(turn, {
        action,
        scope: 'runs',
        runIds: [id],
        ...(action === 'swap_worker'
          ? { provider: 'codex' }
          : action === 'retry'
            ? { guidance: 'Try once more' }
            : {})
      });
      const c = await card(parent);
      assert.equal(c.local?.orchestration?.action, action);
      answerPermit(c.id, c.code, true);
      const result = await pending;
      assert.equal(result.actionOutcome, 'changed', action + JSON.stringify(result));
      const run = await read(id);
      assert.equal(run.status, 'running');
      const { rows } = await db.query<Task>(
        "select * from workflow_tasks where run_id=$1 and status='queued'",
        [id]
      );
      assert.equal(rows.length, 1);
      if (action === 'advance_gate') assert.equal(rows[0].stage_id, 'review');
      if (action === 'retry') assert.match(rows[0].brief, /Try once more/);
      if (action === 'swap_worker') {
        assert.equal(rows[0].target.cli, 'codex');
        assert.equal(rows[0].target.mode, 'plan');
      }
    } finally {
      closeTurn(turn);
    }
  }
  const { queueIdle } = await import('#lib/server/workflows/runtime.ts');
  for (let n = 0; !queueIdle() && n < 200; n++) await delay(10);
  assert.ok(queueIdle());
});
