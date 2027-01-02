import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateWorkerPermissions,
  envelopePermissions,
  updateWorkerMode,
  workerMode,
  workerPermissionsCurrent,
  activeWorkerGrant,
  reviewWorkerPermissions,
  revokeWorkerPermissions,
  workerCommandSignal,
  workerPreviewSignal,
  workerPreviewsAllowed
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

test('declining both Auto shortcuts keeps a restricted grant instead of restoring defaults', () => {
  const limited = reviewWorkerPermissions('parent', ['folder'], {
    selected: [0],
    worktrees: false,
    developer: true,
    commands: false,
    autoSave: false,
    autoCommands: false,
    autoEdits: false
  });
  assert.ok(limited);
  assert.ok(!limited.autoSave && !limited.commands && !limited.autoCommands && !limited.autoEdits);
});

test('temporary previews require an explicit grant and end with the linked Auto step', () => {
  const choice = {
    selected: [0],
    worktrees: false,
    developer: true,
    commands: false,
    autoSave: false,
    autoCommands: true
  };
  const review = (overrides: Partial<typeof choice> & { autoPreviews?: boolean }) =>
    reviewWorkerPermissions('parent', ['folder'], { ...choice, ...overrides });
  assert.ok(!review({})?.autoPreviews);
  assert.ok(!review({ autoPreviews: false })?.autoPreviews);
  assert.ok(!review({ autoPreviews: true, developer: false })?.autoPreviews);
  assert.ok(!review({ autoPreviews: true, autoCommands: false })?.autoPreviews);
  const grant = review({ autoPreviews: true })!;
  assert.equal(grant.autoPreviews, grant.autoCommands);
  const permissions = { ...grant, autoCommands: true, autoPreviews: true };
  const stop = new AbortController();
  for (const [scope, auto] of [
    [permissions, false],
    [{ ...permissions, autoPreviews: undefined }, true],
    [{ ...permissions, autoCommands: false }, true]
  ] as const) {
    const release = activateWorkerPermissions(session, scope, stop.signal, auto)!;
    assert.equal(workerPreviewSignal(session), undefined);
    release();
  }
  for (const end of ['release', 'revoke']) {
    const release = activateWorkerPermissions(session, permissions, stop.signal, true)!;
    assert.equal(workerPreviewSignal({ ...session, chat: 'other' }), undefined);
    const preview = workerPreviewSignal(session);
    assert.ok(preview && !preview.aborted);
    if (end === 'revoke') revokeWorkerPermissions(['folder']);
    else release();
    assert.ok(preview.aborted);
    assert.equal(workerPreviewSignal(session), undefined);
  }
});

const managed = { ...session, worktree: { ...session.worktree!, branch: 'uuli/run/worker' } };
const scope = (posture: 'plan' | 'ask' | 'auto_worktree' = 'auto_worktree', previews = true) =>
  envelopePermissions('parent', ['ancestor'], {
    version: 1,
    project: { path: session.worktree!.source, baseBranch: 'main' },
    posture,
    allowLocalPreviews: previews,
    maxConcurrency: 4,
    approvedProviders: [{ cli: 'claude', profileId: 'primary' }]
  });

test('a reviewed envelope only activates on the isolated checkout of its project and within its mode ceiling', () => {
  const stop = new AbortController();
  for (const checkout of [
    session,
    { ...managed, worktree: { ...managed.worktree, source: '/elsewhere' } },
    {
      ...managed,
      folder: managed.worktree.source,
      worktree: { ...managed.worktree, folder: managed.worktree.source }
    }
  ]) {
    assert.equal(activateWorkerPermissions(checkout, scope(), stop.signal, 'auto'), undefined);
  }
  assert.equal(activateWorkerPermissions(managed, scope('ask'), stop.signal, 'auto'), undefined);
  assert.equal(activateWorkerPermissions(managed, scope('plan'), stop.signal, 'ask'), undefined);
  const release = activateWorkerPermissions(managed, scope('plan'), stop.signal, 'plan')!;
  assert.equal(workerMode(managed), 'plan');
  assert.equal(updateWorkerMode(managed.chat, 'auto'), false);
  assert.equal(updateWorkerMode(managed.chat, 'ask'), false);
  assert.equal(updateWorkerMode(managed.chat, 'ask', scope('ask')), true);
  assert.equal(updateWorkerMode(managed.chat, 'auto', scope('auto_worktree', false)), true);
  assert.ok(!workerPreviewSignal(managed));
  assert.ok(!workerPreviewsAllowed(managed));
  release();
  assert.ok(!activeWorkerGrant(managed));
});

test('only relevant permission changes cancel ongoing Auto work', () => {
  const grant = () => ({ ...scope(), autoCommands: true, autoPreviews: true });
  const original = grant();
  const stop = new AbortController();
  const release = activateWorkerPermissions(managed, original, stop.signal, 'auto')!;
  const command = workerCommandSignal(managed, 'node --version')!;
  const preview = workerPreviewSignal(managed)!;
  revokeWorkerPermissions(['unrelated']);
  assert.ok(updateWorkerMode(managed.chat, 'auto', grant()));
  assert.ok(!command.aborted && !preview.aborted);
  const narrower = { ...scope('auto_worktree', false), autoCommands: true, autoPreviews: false };
  assert.ok(updateWorkerMode(managed.chat, 'auto', narrower));
  assert.ok(command.aborted && preview.aborted);
  assert.ok(!workerPreviewSignal(managed));
  const next = workerCommandSignal(managed, 'node --version')!;
  revokeWorkerPermissions([managed.chat]);
  assert.ok(next.aborted);
  assert.ok(!updateWorkerMode(managed.chat, 'auto', narrower));
  release();
  assert.ok(!activateWorkerPermissions(managed, original, stop.signal, 'auto'));
});

test('changing posture cancels delegated work, keeps the same turn lifetime and cannot restore a revoked approval', () => {
  const stop = new AbortController();
  const grant = { ...scope(), autoCommands: true, autoPreviews: true };
  const release = activateWorkerPermissions(managed, grant, stop.signal, 'auto')!;
  assert.equal(workerMode(managed), 'auto');
  assert.ok(activeWorkerGrant(managed)?.permissions.autoSave);
  for (const blocked of [
    'git push',
    'git -C . push origin main',
    'git -c user.name=Builder -C . commit',
    'node --version && git commit -am demo',
    'gh pr create'
  ])
    assert.ok(!workerCommandSignal(managed, blocked));
  assert.ok(workerCommandSignal(managed, 'git ' + '-c color.ui=no '.repeat(64) + 'status'));
  assert.ok(workerPreviewsAllowed(managed));
  const command = workerCommandSignal(managed, 'node --version');
  const preview = workerPreviewSignal(managed);
  assert.ok(command && preview && !command.aborted && !preview.aborted);
  assert.ok(updateWorkerMode(managed.chat, 'ask'));
  assert.ok(command.aborted && preview.aborted);
  assert.ok(!workerCommandSignal(managed, 'node --version'));
  assert.ok(!activeWorkerGrant(managed)?.permissions.autoSave);
  assert.ok(updateWorkerMode(managed.chat, 'plan'));
  assert.ok(!workerPreviewSignal(managed));
  assert.ok(updateWorkerMode(managed.chat, 'auto'));
  const next = workerCommandSignal(managed, 'npm run check:site');
  assert.ok(next && !next.aborted);
  revokeWorkerPermissions(['ancestor']);
  assert.ok(next.aborted);
  assert.equal(workerMode(managed), 'plan');
  assert.ok(!updateWorkerMode(managed.chat, 'auto'));
  assert.ok(!workerPermissionsCurrent(grant, managed.chat));
  release();
  assert.ok(!workerMode(managed));
  assert.ok(!activateWorkerPermissions(managed, grant, stop.signal, 'auto'));
  assert.ok(activateWorkerPermissions(managed, scope(), stop.signal, 'auto'));
  assert.ok(updateWorkerMode(managed.chat, 'ask'));
  stop.abort();
  assert.ok(!activeWorkerGrant(managed));
});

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
