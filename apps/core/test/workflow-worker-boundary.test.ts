import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Session } from '#lib/server/live/session.ts';
import type { RunEnvelope } from '#lib/server/workflows/envelope.ts';
import { useThrowawayHome } from './home.ts';
const home = useThrowawayHome('workflow-worker-boundary', { scan: true });
const { projectKey } = await import('#lib/server/folder-defaults.ts');

// Hold the two external operations. Authorization, transitions and cancellation
// use the production implementations, including their real transaction order.
const sessions = await import('#lib/server/live/session.ts');
const paths = new Map<string, Session>();
mock.module('#lib/server/live/session.ts', {
  exports: { ...sessions, sessionOf: (id: string) => paths.get(id) ?? null }
});
const live = await import('#lib/server/live/worker-grants.ts');
const chats = await import('#lib/server/chats.ts');
const entered: string[] = [];
mock.module('#lib/server/chats.ts', {
  exports: {
    ...chats,
    say: async (id: string, _trigger: string, opts: { target: { mode: string } }) => {
      const current = paths.get(id)!;
      entered.push(opts.target.mode + ' ' + live.workerMode(current));
      return { reply: { text: 'Checked.' } };
    }
  }
});
const work = await import('#lib/server/live/worktree.ts');
mock.module('#lib/server/live/worktree.ts', {
  exports: { ...work, workflowChanges: async () => ({ commits: [], changedFiles: [] }) }
});
const project = { path: join(home, 'home', 'orchard'), baseBranch: 'main' };
let beforeCheckout: Promise<void> | undefined;
let beforeGit: Promise<void> | undefined;
let checkoutStarted = false;
let operation: { kind: string; signal: AbortSignal } | undefined;
let conflict = false;
const write = async (kind: string, signal: AbortSignal) => {
  if (conflict) {
    const { WorkflowError } = await import('#lib/server/workflows/errors.ts');
    throw new WorkflowError('git_merge_conflict');
  }
  operation = { kind, signal };
  await beforeGit;
  signal.throwIfAborted();
  throw new Error('Should never write with a withdrawn grant');
};
const git = await import('#lib/server/workflows/git-handoff.ts');
mock.module('#lib/server/workflows/git-handoff.ts', {
  exports: {
    ...git,
    provisionWorker: async ({ chat }: { chat: string }) => {
      checkoutStarted = true;
      await beforeCheckout;
      const folder = '/checkout/' + chat;
      const session = {
        chat,
        id: chat,
        folder,
        worktree: { folder, branch: 'uuli/' + chat, source: project.path }
      } as Session;
      paths.set(chat, session);
      return session;
    },
    snapshotWorker: (_session: Session, signal: AbortSignal) => write('snapshot', signal),
    mergeBranches: (_session: Session, _inputs: unknown, signal: AbortSignal) =>
      write('merge', signal)
  }
});
const { team, mem, db, access, plan } = await import('./worker-fixture.ts');
const { drain, workerCapacity } = await import('#lib/server/workflows/runner.ts');
const { cancelWake } = await import('#lib/server/workflows/wakeups.ts');
const { setRunMode, applyLiveModes } = await import('#lib/server/workflows/modes.ts');
const scope: RunEnvelope = { ...plan, project, posture: 'auto_worktree' };
await mem.setSetting('access', { ...access, liveWrites: true });
async function until(predicate: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Worker never reached the expected gate.');
}

test('a Plan change while the worker is waiting for its checkout prevents Auto activation', async (t) => {
  const a = await team(t, ['queued'], undefined, scope);
  await setRunMode({ runId: a.id, version: a.run.version, mode: 'auto' });
  const gate = Promise.withResolvers<void>();
  beforeCheckout = gate.promise;
  try {
    await drain();
    await until(() => checkoutStarted);
    await setRunMode({ runId: a.id, version: (await a.current()).version, mode: 'plan' });
  } finally {
    gate.resolve();
  }
  await until(() => workerCapacity().active === 0);
  cancelWake(a.id);
  assert.deepEqual(entered, ['plan plan']);
  const worker = (await a.tasks())[0].child_chat_id!;
  assert.equal(await mem.getSetting(projectKey(worker)), '~/orchard');
  assert.equal(paths.get(worker)?.worktree?.source, project.path);
  assert.equal(operation, undefined);
  assert.equal((await a.tasks())[0].status, 'completed');
});

for (const kind of ['merge', 'snapshot']) {
  test(
    'an in-flight ' +
      kind +
      ' is cancelled by a Plan downgrade, never by reading the same grant again',
    async (t) => {
      operation = undefined;
      const a = await team(t, ['queued'], undefined, scope);
      await setRunMode({ runId: a.id, version: a.run.version, mode: 'auto' });
      if (kind === 'merge') {
        const run = await a.current();
        run.stages[0].mergeIds = [];
        await db.query('update workflow_runs set stages=$2 where id=$1', [
          a.id,
          JSON.stringify(run.stages)
        ]);
      }
      const gate = Promise.withResolvers<void>();
      beforeGit = gate.promise;
      try {
        await drain();
        await until(() => !!operation);
        const pending = operation as { kind: string; signal: AbortSignal } | undefined;
        assert.equal(pending?.kind, kind);
        const run = await a.current();
        // An unrelated publication carries its old version to applyLiveModes.
        await db.query('update workflow_runs set version=version+1 where id=$1', [a.id]);
        applyLiveModes(run);
        assert.equal(pending?.signal.aborted, false);
        await setRunMode({ runId: a.id, version: run.version + 1, mode: 'plan' });
        assert.equal(pending?.signal.aborted, true);
      } finally {
        gate.resolve();
      }
      await until(() => workerCapacity().active === 0);
      cancelWake(a.id);
      const [task] = await a.tasks();
      assert.notEqual(task.status, 'completed');
      assert.equal(task.workspace.snapshot, undefined);
    }
  );
}

test('a snapshot conflict keeps the completed report with the error', async (t) => {
  conflict = true;
  t.after(() => {
    conflict = false;
  });
  const a = await team(t, ['queued'], undefined, scope);
  await setRunMode({ runId: a.id, version: a.run.version, mode: 'auto' });
  await drain();
  await until(() => workerCapacity().active === 0);
  cancelWake(a.id);
  const [task] = await a.tasks();
  assert.equal(task.status, 'failed');
  assert.equal(task.receipt?.error?.code, 'git_merge_conflict');
  assert.equal(task.receipt?.summary, 'Checked.');
});
