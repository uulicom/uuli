// Run from apps/core with node --test test/provider-journey.test.ts.
// Set UULI_JOURNEY_INTEGRATED=1 to require all five waves.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

// Close the shared database before the home helper deletes its directory.
after(async () => {
  const f = await shared?.catch(() => undefined);
  if (f) await f.mem.close();
});

const scratch = useThrowawayHome('journey', { scan: true, tmp: true, closeMemory: false });
const { mergeChecks, receipt } = await import('../src/lib/server/workflows/receipt.ts');
const { activityRows } = await import('../src/lib/chats/progress.ts');

async function fixture() {
  const f = await import('./worker-fixture.ts');
  await f.mem.setSetting('maxConcurrentWorkers', 0);
  await f.mem.setSetting('access', f.access);
  return f;
}

let shared: ReturnType<typeof fixture> | undefined;
const workers = () => (shared ??= fixture());
function missing(...files: string[]) {
  const absent = files.filter((file) => !existsSync(join(import.meta.dirname, '..', file)));
  return absent.length ? 'Requires ' + absent.join(', ') : false;
}

function journey(name: string, reason: string | false, run: (t: TestContext) => Promise<void>) {
  if (reason && process.env.UULI_JOURNEY_INTEGRATED === '1') {
    test(name, () => assert.fail(reason));
    return;
  }
  test(name, { skip: reason }, run);
}

const server = 'src/lib/server/';
const discovery = missing(
  server + 'live/repo-remote.ts',
  server + 'workflows/revisions.ts',
  server + 'workflows/revision-evidence.ts'
);

journey('1. stale tracking to an exact assignment in the requesting chat', discovery, async (t) => {
  const { remoteQuery } = await import('#lib/server/live/repo-remote.ts');
  const { observeDiscovery } = await import('#lib/server/workflows/revision-evidence.ts');
  const { bindRevision } = await import('#lib/server/workflows/revisions.ts');
  const { team, parentTurn } = await workers();
  const a = await team(t, ['completed']);
  const turn = await parentTurn(t, a.parent);
  const root = join(scratch, 'repo');
  turn.project = root;
  const repo = 'garden/seed';
  const old = '1'.repeat(40);
  const sha = '2'.repeat(40);
  const objects = new Set([old]);
  const transfers: string[] = [];
  const io = {
    current: async () => true,
    get: async (path: string) => {
      if (path === 'repos/' + repo) return { full_name: repo, default_branch: 'main' };
      assert.equal(path, 'repos/' + repo + '/git/ref/heads/main');
      return { ref: 'refs/heads/main', type: 'commit', sha };
    },
    local: async () => old,
    fetchCommit: async (id: string) => {
      transfers.push(id);
      objects.add(id);
      return id;
    }
  };
  const status = await remoteQuery(repo, { action: 'remote_status' }, io);
  assert.equal(Reflect.get(status, 'trackingState'), 'stale');
  const query = { action: 'fetch', branch: 'main', expectedSha: sha } as const;
  const stale = { ...query, expectedSha: old };
  const moved = await remoteQuery(repo, stale, io);
  assert.deepEqual(moved, { moved: true });
  assert.deepEqual(transfers, []);
  const revision = { kind: 'remote', branch: 'main', sha } as const;
  const git = {
    identity: () => 'garden',
    origin: async () => repo,
    inspect: async (_path: string, _common: string, args: string[]) => {
      assert.equal(args.at(-1), sha + '^{commit}');
      return objects.has(sha) ? sha : '';
    }
  };
  const pin = (chat: string, id = sha) =>
    bindRevision(root, 'git', { ...revision, sha: id }, undefined, git, chat);
  const observe = (request: typeof query, result: unknown) =>
    observeDiscovery(
      turn,
      request,
      [
        {
          cite: 'repo:github#fetch',
          text: '',
          passage: { head: 'GitHub', mine: false, file: true, passage: JSON.stringify(result) }
        }
      ],
      git.identity
    );
  observe(stale, moved);
  await assert.rejects(pin(a.parent, old), { code: 'permission_denied' });
  await assert.rejects(pin(a.parent), { code: 'permission_denied' });

  const result = await remoteQuery(repo, query, io);
  assert.deepEqual(transfers, [sha]);
  assert.deepEqual(result, { repo, branch: 'main', sha, fetched: true });
  await assert.rejects(pin(a.parent), { code: 'permission_denied' });
  observe(query, result);
  await assert.rejects(pin(a.parent, old), { code: 'permission_denied' });
  await assert.rejects(pin('other'), { code: 'permission_denied' });
  assert.deepEqual((await pin(a.parent)).selection, revision);
});

const review = missing(server + 'workflows/access-review.ts');
for (const approve of [false, true]) {
  journey('2. scoped provider renewal ' + (approve ? 'approved' : 'denied'), review, async (t) => {
    const { team, parentTurn } = await workers();
    const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
    const { answerPermit, permitAsks } = await import('#lib/server/ai/permits.ts');
    const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
    const a = await team(t, ['completed']);
    const turn = await parentTurn(t, a.parent);
    turn.coordinating = true;
    turn.teamRun = a.id;
    const tools = await localCatalog(turn, true);
    assert.ok(tools);
    revokeWorkerPermissions([a.parent]);
    const check = () => tools.call('check_workers', { runId: a.id }, turn.signal);
    const blocked = await check();
    assert.ok(blocked.isError);
    const gap = JSON.parse(blocked.content![0].text!);
    assert.equal(gap.reasonCode, 'access_review_required');
    const pending = tools.call(
      'request_access_review',
      {
        runId: a.id,
        operationId: gap.operationId
      },
      turn.signal
    );
    const card = () => permitAsks().find((p) => p.chat === a.parent && p.local?.orchestration);
    for (let i = 0; !card() && i < 200; i++) await delay(10);
    const ask = card();
    assert.ok(ask?.once);
    assert.deepEqual(
      ask.local!.orchestration!.runs.map((run) => run.id),
      [a.id]
    );
    assert.equal(ask.local!.orchestration!.mode, 'plan');
    assert.ok(answerPermit(ask.id, ask.code, approve));
    const decision = JSON.parse((await pending).content![0].text!);
    assert.equal(decision.decision, approve ? 'approved' : 'denied');
    if (!approve) assert.deepEqual(decision.supportedNextActions, ['wait_for_user']);
    assert.deepEqual(await a.tasks(), a.rows);
    assert.equal(Boolean((await check()).isError), !approve);
    assert.equal(card(), undefined);
  });
}

test('3. closing a work session invalidates its handle and preserves the folder', async (t) => {
  const { startSession, stopSession, sessionOf } = await import('#lib/server/live/session.ts');
  const folder = join(process.env.UULI_SCAN_HOME!, 'Garden');
  mkdirSync(join(folder, '.git'), { recursive: true });
  const chat = 'garden-session';
  const opened = startSession(chat, folder, { folders: [] });
  assert.ok(opened.ok);
  t.after(() => {
    stopSession(chat);
  });
  assert.equal(sessionOf(chat)?.id, opened.session.id);
  assert.ok(stopSession(chat));
  assert.equal(sessionOf(chat), null);
  assert.ok(existsSync(folder));
});

journey(
  '3. a disposable fixture cannot remove a sibling profile',
  missing('scripts/dev-preview.ts'),
  async (t) => {
    const { previewProfile } = await import('../scripts/dev-preview.ts');
    const first = previewProfile(4811);
    t.after(first.remove);
    const next = previewProfile(4812);
    t.after(next.remove);
    for (const profile of [first, next]) {
      writeFileSync(join(profile.root, 'marker'), profile.root);
    }
    first.remove();
    assert.equal(existsSync(first.root), false);
    assert.equal(readFileSync(join(next.root, 'marker'), 'utf8'), next.root);
    next.remove();
    assert.equal(existsSync(next.root), false);
  }
);

function partialReceipt() {
  const partial = receipt('Provider stopped', {
    outcome: 'failed',
    changedFiles: [{ path: 'unverified.txt' }],
    checks: [{ name: 'Build', passed: true }]
  });
  partial.checks = mergeChecks([{ name: 'build', passed: false }], partial.checks);
  return partial;
}

test('4. recovery retains failed Dev evidence and interrupts only orphaned work', async (t) => {
  const { team, db } = await workers();
  const { recover } = await import('#lib/server/workflows/runner.ts');
  const { workerNotice } = await import('#lib/server/workflows/wakeups.ts');
  const a = await team(t, ['failed', 'running']);
  const partial = partialReceipt();
  partial.changedFiles.push({ path: 'seed.ts' });
  await db.query('update workflow_tasks set receipt=$2,workspace=$3 where id=$1', [
    a.rows[0].id,
    JSON.stringify(partial),
    JSON.stringify({ checkout: join(scratch, 'garden') })
  ]);
  await recover(db, []);
  await recover(db, []);
  const [failed, orphan] = await a.tasks();
  assert.equal(orphan.status, 'interrupted');
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.receipt?.changedFiles, partial.changedFiles);
  const notice = JSON.parse(workerNotice(a.run, failed));
  assert.equal(notice.recovery.recordedFiles, 1);
  assert.equal(notice.recovery.recordedChecks, 1);
  assert.equal(notice.recovery.hasCheckoutRecord, true);
  assert.equal(notice.previewVerified, false);
});

test('5. partial Dev receipts retain observed failure and exclude unverified files', () => {
  const partial = partialReceipt();
  assert.equal(partial.outcome, 'failed');
  assert.deepEqual(partial.changedFiles, []);
  assert.deepEqual(partial.commits, []);
  assert.deepEqual(partial.checks, [{ name: 'build', passed: false, source: 'observed' }]);
});

test('5. overlapping progress keeps the unfinished call and the failed result visible', () => {
  const step = { kind: 'tool', text: 'Checking garden' } as const;
  const rows = activityRows([
    { ...step, at: 1 },
    { ...step, at: 2, end: 3, failed: true },
    { ...step, at: 4, end: 5 }
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].failures, 1);
  assert.equal(rows[0].end, undefined);
});
