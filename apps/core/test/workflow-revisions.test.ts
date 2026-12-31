import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { Revision } from '#lib/server/workflows/revisions.ts';
import type { Worktree } from '#lib/server/live/worktree.ts';

useThrowawayHome('workflow-revisions', { scan: true });
const { team, step, parentTurn, access, mem, db, plan } = await import('./worker-fixture.ts');
const { spawn, message, orchestration, mergeInputs } =
  await import('#lib/server/workflows/tools.ts');
const { insertWorker, settle, checkWorker } = await import('#lib/server/workflows/runner.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { bindRevision, checkAssignment, staleInputs } =
  await import('#lib/server/workflows/revisions.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
const sha = 'a'.repeat(40),
  moved = 'b'.repeat(40);
const branch = { kind: 'branch', ref: 'refs/heads/fruit', sha } as const;
const selection = { selection: branch, repository: 'root' };
const request = { task: 'Check the orchard.', who: 'builtin-reviewer' };

test('only one exact revision is accepted, never a checkout path or an implicit update', () => {
  for (const revision of [
    { ...branch, sha: 'a123456' },
    { ...branch, sha: 'HEAD' },
    { ...branch, ref: 'refs/heads/fruit~1' },
    { ...branch, ref: 'refs/heads/uuli/other/worker' },
    { ...branch, ref: 'refs/remotes/other/main' },
    { ...branch, ref: 'refs/tags/red' },
    { ...branch, ref: 'refs/heads/../main' },
    { kind: 'pull', number: -1, sha },
    { kind: 'pull', number: 1, sha, url: 'file:///tmp' },
    { kind: 'commit', sha, path: 'elsewhere' },
    { kind: 'commit', sha: sha + '^' }
  ])
    assert.equal(spawn.safeParse({ ...request, worktree: { revision } }).success, false);
  for (const extra of [{ sharedWithWorkerId: 'one' }, { fromWorkerId: 'two' }])
    assert.equal(
      spawn.safeParse({ ...request, worktree: { revision: branch, ...extra } }).success,
      false
    );
  assert.equal(
    message.safeParse({ workerId: 'one', message: 'refresh', worktree: { revision: branch } })
      .success,
    false
  );
});

for (const [input, ref] of [
  [branch, branch.ref],
  [{ kind: 'branch', ref: 'refs/remotes/origin/main', sha }, 'refs/remotes/origin/main'],

  [{ kind: 'commit', sha }, sha]
] satisfies [Revision, string][])
  test('pin and recheck ' + ref, async () => {
    const worktree = { revision: input };
    assert.deepEqual(spawn.parse({ ...request, worktree }).worktree, worktree);
    let head = sha;
    const git = {
      identity: () => 'root',
      origin: async () => 'owner/repo',
      inspect: async (source: string, common: string, args: string[]) => {
        assert.equal(source, 'repo');
        assert.equal(common, 'git');
        assert.deepEqual(args, [
          '--no-replace-objects',
          'rev-parse',
          '--verify',
          ref + '^{commit}'
        ]);
        return head + '\n';
      }
    };
    const bound = await bindRevision('repo', 'git', input, undefined, git);
    assert.deepEqual(bound, { selection: input, repository: 'root' });
    head = moved;
    await assert.rejects(bindRevision('repo', 'git', input, bound, git), { code: 'worker_busy' });
    head = '';
    await assert.rejects(bindRevision('repo', 'git', input, bound, git), { code: 'worker_busy' });
  });

for (const id of [{ number: 14 }, { branch: 'fruit' }])
  test(
    'GitHub discovery binds ' + JSON.stringify(id) + ' to the chat, origin and local object',
    async (t) => {
      const { observeDiscovery } = await import('#lib/server/workflows/revision-evidence.ts');
      const a = await team(t, ['completed']);
      const turn = await parentTurn(t, a.parent);
      turn.project = 'repo';
      const input: Revision = id.number
        ? { kind: 'pull', number: id.number, sha }
        : { kind: 'remote', branch: id.branch!, sha };
      const repo = 'orchard/fruit';
      const git = {
        identity: () => 'root',
        origin: async () => repo,
        inspect: async (_source: string, _common: string, args: string[]) => {
          assert.equal(args.at(-1), sha + '^{commit}');
          return sha;
        }
      };
      const query = { action: 'fetch', expectedSha: sha, ...id };
      const lines = (value: string) => [
        {
          cite: 'repo:github#fetch' as const,
          text: '',
          passage: {
            head: 'GitHub',
            mine: false,
            file: true as const,
            passage: JSON.stringify({ repo, sha: value, fetched: true, fork: false, ...id })
          }
        }
      ];
      const select = (parent = a.parent) =>
        bindRevision('repo', 'git', input, undefined, git, parent);
      await assert.rejects(select(), { code: 'permission_denied' });
      observeDiscovery(turn, query, lines(sha), () => 'root');
      const pin = await select();
      assert.equal(pin.repo, repo);
      await assert.rejects(select('other'), { code: 'permission_denied' });
      await assert.rejects(
        bindRevision('repo', 'git', input, pin, { ...git, origin: async () => 'different/repo' }),
        { code: 'permission_denied' }
      );
      observeDiscovery(turn, { ...query, expectedSha: moved }, lines(moved), () => 'root');
      await assert.rejects(bindRevision('repo', 'git', input, pin, git), {
        code: 'permission_denied'
      });
      observeDiscovery(turn, query, [], () => 'root');
      await assert.rejects(select(), { code: 'permission_denied' });
    }
  );

test('a replaced repository, a switched checkout or a moved HEAD fails closed', async () => {
  let repo = 'root';
  const inspect = async () => {
    repo = 'new';
    return sha;
  };
  await assert.rejects(
    bindRevision('repo', 'git', branch, selection, {
      identity: () => repo,
      inspect,
      origin: async () => 'owner/repo'
    }),
    { code: 'permission_denied' }
  );
  const tree: Worktree = {
    branch: 'uuli/one/two',
    source: 'repo',
    common: 'git',
    folder: 'copy',
    initial: sha,
    identity: { common: '1', folder: '2' }
  };
  const git = {
    linked: () => true,
    previewHead: async () => sha,
    bindRevision: async () => selection
  };
  await checkAssignment(tree, selection, sha, git);
  await assert.rejects(checkAssignment({ ...tree, initial: moved }, selection, sha, git), {
    code: 'permission_denied'
  });
  await assert.rejects(checkAssignment(tree, selection, sha, { ...git, linked: () => false }), {
    code: 'permission_denied'
  });
  await assert.rejects(
    checkAssignment(tree, selection, sha, { ...git, previewHead: async () => moved }),
    { code: 'worker_busy' }
  );
});

test('a team without project access cannot assign a revision or refresh a checkout', async (t) => {
  const a = await team(t, ['completed']);
  const turn = await parentTurn(t, a.parent);
  for (const refreshWorkerId of [undefined, a.rows[0].id]) {
    const r = await orchestration(turn, 'spawn_worker', {
      ...request,
      runId: a.id,
      refreshWorkerId,
      worktree: { revision: branch }
    });
    assert.ok(r.refused);
  }
  assert.equal((await a.tasks()).length, 1);
});

test('explicit refresh keeps dirty work and retires the prior result without redirecting reviews', async (t) => {
  const a = await team(t, ['completed', 'completed']);
  const [old, review] = a.rows;
  const snapshot = {
    branch: 'uuli/one/two',
    dirty: true,
    worktreePath: 'old',
    commit: sha,
    diffStats: { files: ['fruit'], binary: [], added: 1, removed: 0 }
  };
  const workspace = { ...old.workspace, snapshot, checkout: 'old' };
  await db.query('update workflow_tasks set workspace=$2 where id=$1', [
    old.id,
    JSON.stringify(workspace)
  ]);
  review.workspace.inputs = [{ workerId: old.id, commit: sha, attempt: old.stage_attempt }];
  const refresh = {
    ...step(a.parent, plan),
    refreshWorkerId: old.id,
    refreshAttempt: old.stage_attempt,
    revision: selection
  };
  await db.transaction((tx) => insertWorker(tx, a.run, refresh));
  const rows = await a.tasks();
  const prior = rows.find((r) => r.id === old.id)!;
  const next = rows.find((r) => r.id === refresh.id)!;
  assert.deepEqual(prior.workspace, { ...workspace, supersededBy: next.id });
  assert.equal(next.child_chat_id, null);
  assert.equal(next.workspace.checkout, undefined);
  assert.equal(next.workspace.snapshot, undefined);
  assert.deepEqual(next.workspace.selection, branch);
  assert.deepEqual(staleInputs(review, rows), [old.id]);
  assert.deepEqual(mergeInputs(rows), []);
  assert.throws(() => checkWorker({ ...a.run, current_stage_index: 0 }, prior), {
    code: 'worker_busy'
  });
  await assert.rejects(insertWorker(db, a.run, { ...refresh, id: 'another' }), {
    code: 'worker_busy'
  });
});

test('refresh rejects a busy or unrelated worker', async (t) => {
  const a = await team(t, ['running']);
  for (const refreshWorkerId of [a.rows[0].id, 'elsewhere']) {
    await assert.rejects(
      insertWorker(db, a.run, { ...step(a.parent, plan), refreshWorkerId, revision: selection }),
      { code: refreshWorkerId === 'elsewhere' ? 'worker_not_found' : 'worker_busy' }
    );
  }
  assert.equal((await a.tasks()).length, 1);
});

test('a completed review cannot sign off on newer inputs', async (t) => {
  const a = await team(t, ['completed', 'completed']);
  const [source, review] = a.rows;
  const turn = await parentTurn(t, a.parent);
  a.run.stages[1].role = 'review';
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  review.workspace.inputs = [{ workerId: source.id, attempt: source.stage_attempt, commit: sha }];
  await db.query('update workflow_tasks set workspace=$2 where id=$1', [
    review.id,
    JSON.stringify(review.workspace)
  ]);
  const result = await orchestration(turn, 'control_workers', {
    runId: a.id,
    action: 'finish_run',
    summary: 'Ready.'
  });
  assert.ok(result.refused);
  assert.match(result.notes.join(' '), /revision changed/);
  assert.equal((await a.current()).status, 'running');
});

test('a review cannot settle after its input changes', async (t) => {
  const a = await team(t, ['completed', 'running']);
  const [source, review] = a.rows;
  a.run.stages[1].role = 'review';
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  review.workspace.inputs = [{ workerId: source.id, attempt: source.stage_attempt }];
  await db.query('update workflow_tasks set stage_attempt=stage_attempt+1 where id=$1', [
    source.id
  ]);
  await assert.rejects(settle(db, review, receipt('Ready.'), 'completed'), { code: 'worker_busy' });
  assert.equal((await a.tasks())[1].status, 'running');
});
