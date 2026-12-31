import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

const dir = realpathSync(
  useThrowawayHome('team-mode', { scan: true, tmp: true, closeMemory: true })
);
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', {
  exports: { ...homes, macDesktop: () => process.platform === 'darwin' }
});
const { team, access, mem, db, plan, parentTurn } = await import('./worker-fixture.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { permitAsks, answerPermit } = await import('#lib/server/ai/permits.ts');
const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const proposals = await import('#lib/server/workflows/proposals.ts');

test(
  'expired Plan access and a move to Ask require separate decisions',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const path = join(dir, 'home', 'Grove');
    execFileSync('git', ['init', '-q', '-b', 'main', path]);
    await mem.setSetting('access', { ...access, liveWrites: true });
    await mem.setSetting('maxConcurrentWorkers', 0);
    const scope = { ...plan, project: { path, baseBranch: 'main' } };
    const a = await team(t, ['completed'], undefined, scope);
    await mem.setSetting(projectKey(a.parent), path);
    const turn = await parentTurn(t, a.parent);
    revokeWorkerPermissions([a.parent]);
    const change = () =>
      orchestration(turn, 'control_workers', {
        action: 'set_mode',
        mode: 'ask',
        runId: a.id,
        workerIds: [a.rows[0].id]
      });
    const gap = JSON.parse((await change()).notes[0]);
    assert.deepEqual(gap.supportedNextActions, ['request_access_review']);
    const pending = orchestration(turn, 'request_access_review', {
      runId: a.id,
      operationId: gap.operationId
    });
    for (let i = 0; i < 200 && !permitAsks().length; i++) await delay(10);
    const [review] = permitAsks();
    if (!review) assert.fail(JSON.stringify(await pending));
    assert.equal(review.local?.orchestration?.mode, 'plan');
    assert.ok(answerPermit(review.id, review.code, true));
    assert.equal(JSON.parse((await pending).notes[0]).decision, 'approved');
    const renewed = { ...scope, version: scope.version + 1 };
    assert.deepEqual((await a.current()).stages[0].envelope, renewed);
    assert.deepEqual(await a.tasks(), a.rows);
    assert.equal(turn.handoffProposal, undefined);
    const reply = await change();
    assert.ok(reply.waiting);
    assert.equal(JSON.parse(reply.lines[0].passage!.passage).reasonCode, 'needs_approval');
    await proposals.commitProposal(turn.handoffProposal!);
    closeTurn(turn);
    const [card] = permitAsks();
    assert.equal(card.chats?.envelope?.posture, 'ask');
    await proposals.answerHandoff(card.id, card.code, false);
    assert.deepEqual((await a.current()).stages[0].envelope, renewed);
    assert.deepEqual(await a.tasks(), a.rows);
  }
);

test(
  'parallel mode changes without attachments share a single approval',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const path = join(dir, 'home', 'Orchard');
    mkdirSync(path, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', path]);
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Start'
      ],
      { cwd: path }
    );
    await mem.setSetting('access', { ...access, liveWrites: true });
    await mem.setSetting('maxConcurrentWorkers', 0);
    const a = await team(t, ['running', 'running'], undefined, {
      ...plan,
      project: { path, baseBranch: 'main' }
    });
    await mem.setSetting(projectKey(a.parent), path);
    const turn = await parentTurn(t, a.parent);
    const replies = await Promise.all(
      a.rows.map((task) =>
        orchestration(turn, 'control_workers', {
          action: 'set_mode',
          mode: 'ask',
          runId: a.id,
          workerIds: [task.id]
        })
      )
    );
    assert.ok(
      replies.every((r) => r.waiting),
      JSON.stringify(replies)
    );
    for (const reply of replies) {
      const result = JSON.parse(reply.lines[0].passage!.passage);
      assert.equal(result.reasonCode, 'needs_approval');
      assert.equal(result.runId, a.id);
      assert.deepEqual(result.supportedNextActions, ['wait_for_user']);
    }
    const follow = {
      runId: a.id,
      workerId: a.rows[0].id,
      mode: 'ask',
      message: 'Review the orchard notes.'
    };
    assert.ok((await orchestration(turn, 'message_worker', follow)).waiting);
    assert.ok(
      (await orchestration(turn, 'message_worker', { ...follow, message: 'A different task.' }))
        .refused
    );
    const saved = await db.query('select id from workflow_proposals where source=$1', [
      turn.list!.line
    ]);
    assert.equal(saved.rows.length, 1);
    assert.equal(permitAsks().length, 0);
    await proposals.commitProposal(turn.handoffProposal!);
    closeTurn(turn);
    const [card] = permitAsks();
    assert.equal(permitAsks().length, 1);
    assert.equal(card.chats?.tasks.length, 2);
    assert.equal(
      await proposals.answerHandoff(card.id, card.code, true, {
        selected: [0, 1],
        envelope: card.chats!.envelope
      }),
      'started'
    );
    assert.deepEqual(
      (await a.tasks()).map((task) => task.target.mode),
      ['ask', 'ask']
    );
    assert.deepEqual((await a.tasks())[0].workspace.messages, [follow.message]);
    assert.equal(permitAsks().length, 0);
  }
);
