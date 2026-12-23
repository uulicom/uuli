import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateWorkerPermissions,
  activeWorkerGrant,
  reviewWorkerPermissions,
  revokeWorkerPermissions,
  workerCommandSignal
} from '#lib/server/live/worker-grants.ts';
import type { Session } from '#lib/server/live/session.ts';
const session: Session = {
  id: 'work-one',
  chat: 'child',
  folder: '/checkout',
  shown: '/checkout',
  checks: [],
  commitsFine: null,
  started: '',
  ends: '',
  worktree: { branch: 'one', source: '/source', folder: '/checkout', common: '/source/.git' }
};
const approved = () =>
  reviewWorkerPermissions('parent', ['folder', 'ancestor'], {
    selected: [0],
    worktrees: true,
    commands: true,
    autoSave: true,
    commandPrefixes: ['node --test']
  })!;

test('grants bind a linked checkout to the worker session and last only for its active turn', () => {
  const stop = new AbortController();
  const choice = approved();
  assert.equal(
    activateWorkerPermissions({ ...session, worktree: undefined }, choice, stop.signal),
    undefined
  );
  const release = activateWorkerPermissions(session, choice, stop.signal)!;
  assert.ok(activeWorkerGrant(session)?.permissions.autoSave);
  assert.ok(workerCommandSignal(session, 'node --test a.js'));
  assert.ok(!workerCommandSignal(session, 'npm test'));
  assert.ok(!workerCommandSignal(session, 'git push'));
  for (const changed of [
    { id: 'other' },
    { chat: 'other' },
    { folder: 'other' },
    { worktree: { ...session.worktree!, branch: 'other' } }
  ])
    assert.ok(!activeWorkerGrant({ ...session, ...changed }));
  release();
  assert.ok(!activeWorkerGrant(session));
});

test('Stop, Private Mode and folder changes revoke access and cancel delegated commands', () => {
  for (const why of ['stop', 'private', 'folder', 'ancestor', 'parent', 'child']) {
    const stop = new AbortController();
    const permissions = approved();
    const release = activateWorkerPermissions(session, permissions, stop.signal)!;
    const command = workerCommandSignal(session, 'node --test')!;
    revokeWorkerPermissions(['other']);
    assert.ok(!command.aborted);
    if (why === 'stop') stop.abort();
    else revokeWorkerPermissions(why === 'private' ? undefined : [why]);
    assert.ok(command.aborted);
    assert.ok(!activeWorkerGrant(session));
    assert.ok(!activateWorkerPermissions(session, permissions, stop.signal));
    release();
  }
});
