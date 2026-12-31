import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import type { Worktree } from '#lib/server/live/worktree.ts';
import type { Session } from '#lib/server/live/session.ts';

useThrowawayHome('workflow-revision-checkout', { scan: true });
const home = realpathSync(process.env.UULI_SCAN_HOME!);
const source = join(home, 'Orchard');
const common = join(source, 'common');
mkdirSync(common, { recursive: true });
const project = { path: source, baseBranch: 'main' };
const old = 'a'.repeat(40),
  next = 'b'.repeat(40);
let tip = old;
const sessions = new Map<string, Session>();
const created: string[] = [];
const scope = await import('#lib/server/live/write-scope.ts');
mock.module('#lib/server/live/write-scope.ts', {
  exports: { ...scope, addable: (path: string) => ({ ok: true, path, kind: 'code', shown: path }) }
});
const live = await import('#lib/server/live/session.ts');
mock.module('#lib/server/live/session.ts', {
  exports: {
    ...live,
    sessionOf: (chat: string) => sessions.get(chat),
    restrictWorkerSession: (chat: string, id: string) => sessions.get(chat)?.id === id
  }
});
const git = await import('#lib/server/live/worktree.ts');
mock.module('#lib/server/live/worktree.ts', {
  exports: {
    ...git,
    worktreeMissing: () => false,
    preferredBase: async () => 'head',
    commonDir: (path: string) => (path === source ? common : null),
    inspectProjectGit: async (_folder: string, _common: string, args: string[]) => {
      assert.equal(args.at(-1), 'refs/heads/fruit^{commit}');
      return tip;
    },
    previewHead: async (tree: Worktree) => tree.initial,
    linked: (tree: Worktree) => tree.common === common && created.includes(tree.folder),
    beginWork: async (chat: string, path: string, ...args: unknown[]) => {
      assert.equal(path, source);
      const { branch, commit } = args.at(-1) as { branch: string; commit: string };
      const folder = join(home, branch.replaceAll('/', '-'));
      mkdirSync(folder);
      created.push(folder);
      const worktree: Worktree = {
        source,
        common,
        folder,
        branch,
        initial: commit,
        identity: { folder: '1', common: '2' }
      };
      const session = { chat, id: chat, folder, worktree } as Session;
      sessions.set(chat, session);
      return { ok: true, session };
    }
  }
});
const { mem, access, team, plan, parentTurn } = await import('./worker-fixture.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { provisionWorker, selectRevision } = await import('#lib/server/workflows/git-handoff.ts');
await mem.setSetting('access', { ...access, liveWrites: true });
await mem.setSetting('maxConcurrentWorkers', 0);

async function call(token: string, name: string, args: object) {
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const response = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer ' + token,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
  );
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.ok(result?.content, JSON.stringify(result));
  return result as { isError?: boolean; content: { text: string }[] };
}

const revision = { kind: 'branch', ref: 'refs/heads/fruit', sha: old } as const;
const request = { who: 'builtin-reviewer', task: 'Check the orchard.' };

for (const [name, field, value] of [
  ['spawn_worker', 'revision', revision],
  ['spawn_worker', 'who', { agentId: request.who, revision }],
  ['message_worker', 'worktree', { revision }],
  ['message_worker', 'revision', revision],
  ['message_worker', 'refreshWorkerId', 'other']
] as const)
  test('direct MCP rejects ' + name + '.' + field + ' before dispatch', async (t) => {
    const a = await team(t, ['completed']);
    const turn = await parentTurn(t, a.parent);
    const args =
      name === 'spawn_worker' ? request : { workerId: a.rows[0].id, message: 'Review again.' };
    const result = await call(turn.token, name, { ...args, runId: a.id, [field]: value });
    assert.equal(turn.calls, 0);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, new RegExp(field));
    assert.equal(turn.handoffProposal, undefined);
    assert.deepEqual(await a.tasks(), a.rows);
  });

test('guest MCP rejects a worktree instead of proposing an unpinned assignment', async (t) => {
  const a = await team(t, ['completed']);
  const turn = await parentTurn(t, a.parent);
  turn.guest = { id: request.who, parentProfile: 'parent', check: async () => access };
  const result = await call(turn.token, 'spawn_worker', {
    task: request.task,
    worktree: { revision }
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /worktree/);
  assert.equal(turn.calls, 0);
  assert.equal(turn.handoffProposal, undefined);
});

const reviewer = { agentId: request.who };

for (const [field, value] of [
  ['revision', revision],
  ['worktree', { revision }]
] as const)
  test('direct MCP rejects spawn_worker.who.' + field + ' before dispatch', async (t) => {
    const a = await team(t, ['completed'], undefined, { ...plan, project, posture: 'ask' });
    await mem.setSetting(projectKey(a.parent), source);
    const turn = await parentTurn(t, a.parent);
    const result = await call(turn.token, 'spawn_worker', {
      ...request,
      runId: a.id,
      who: { ...reviewer, [field]: value }
    });
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.match(result.content[0].text, /who/);
    assert.match(result.content[0].text, new RegExp(field));
    assert.equal(turn.calls, 0);
    assert.equal(turn.handoffProposal, undefined);
    assert.deepEqual(await a.tasks(), a.rows);
    assert.equal((await a.current()).stages.length, 1);
  });

for (const who of [request.who, reviewer])
  test('direct MCP preserves worktree.revision with ' + typeof who + ' who', async (t) => {
    const a = await team(t, ['completed'], undefined, { ...plan, project, posture: 'ask' });
    await mem.setSetting(projectKey(a.parent), source);
    const turn = await parentTurn(t, a.parent);
    const result = await call(turn.token, 'spawn_worker', {
      ...request,
      who,
      runId: a.id,
      worktree: { revision }
    });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.equal(turn.calls, 1);
    const stages = (await a.current()).stages;
    assert.equal(stages.length, 2);
    assert.deepEqual(stages[1].revision?.selection, revision);
  });

test('a moved ref cannot create a checkout and explicit refresh leaves tracked and untracked edits alone', async (t) => {
  const a = await team(t, ['completed'], undefined, { ...plan, project, posture: 'ask' });
  await mem.setSetting(projectKey(a.parent), source);
  const turn = await parentTurn(t, a.parent);
  const pin = await selectRevision(source, revision, a.parent);
  const job = {
    chat: a.rows[0].child_chat_id!,
    workerId: a.rows[0].id,
    runId: a.id,
    project,
    revision: pin
  };
  const first = await provisionWorker(job);
  for (const name of ['notes.txt', 'untracked.txt'])
    writeFileSync(join(first.folder, name), 'unfinished ' + name);
  tip = next;
  await assert.rejects(provisionWorker({ ...job, chat: 'stale', workerId: 'stale' }), {
    code: 'worker_busy'
  });
  assert.equal(created.length, 1);
  const spawn = (sha: string) =>
    orchestration(turn, 'spawn_worker', {
      who: 'builtin-reviewer',
      task: 'Review the updated fruit tree.',
      runId: a.id,
      refreshWorkerId: job.workerId,
      worktree: { revision: { ...revision, sha } }
    });
  const stale = await spawn(old);
  assert.ok(stale.refused, JSON.stringify(stale));
  assert.equal((await a.tasks())[0].workspace.supersededBy, undefined);
  const result = await spawn(next);
  assert.ok(!result.refused && !result.waiting, JSON.stringify(result));
  const { workerId } = JSON.parse(result.lines[0].passage!.passage);
  const fresh = (await a.current()).stages.find((s) => s.id === workerId)!;
  assert.equal(fresh.revision?.selection.sha, next);
  const second = await provisionWorker({
    chat: 'fresh',
    workerId,
    runId: a.id,
    project,
    revision: fresh.revision
  });
  assert.notEqual(first.folder, second.folder);
  assert.notEqual(first.worktree.branch, second.worktree.branch);
  assert.equal(second.worktree.initial, next);
  assert.equal(created.length, 2);
  for (const name of ['notes.txt', 'untracked.txt'])
    assert.equal(readFileSync(join(first.folder, name), 'utf8'), 'unfinished ' + name);
});
