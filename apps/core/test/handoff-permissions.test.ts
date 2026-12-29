import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateWorkerPermissions,
  approvedStarter,
  activeWorkerGrant,
  reviewWorkerPermissions,
  revokeWorkerPermissions,
  workerCommandSignal,
  workerPreviewSignal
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

test('only reviewed Auto workers get offline commands and approved starter scripts during the turn', () => {
  const stop = new AbortController();
  const grant = {
    ...approved(),
    autoSave: false,
    autoEdits: true,
    autoCommands: true,
    starterPackage: true
  };
  const text = JSON.stringify({
    name: 'demo',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: { dev: 'node scripts/dev.mjs', test: 'node --test' }
  });
  const check = (contents: string, name = 'package.json', before: string | null = null) =>
    approvedStarter(grant, session.chat, name, before, contents);
  assert.ok(check(text));
  assert.ok(!check(text, 'nested/package.json'));
  assert.ok(!check(text, 'package.json', '{}'));
  for (const invalid of [
    text.replace('node --test', 'node --test && echo unexpected'),
    text.replace('"dev":', '"install":"node post.js","dev":'),
    text.replace('true', 'false'),
    text.replace('"scripts":', '"dependencies":{},"scripts":'),
    text.replace('"scripts":', '"scripts":{"install":"echo duplicate"},"scripts":'),
    'invalid'
  ])
    assert.ok(!check(invalid));
  const other = activateWorkerPermissions(session, grant, stop.signal)!;
  assert.ok(!activeWorkerGrant(session)?.permissions.autoSave);
  assert.ok(!workerCommandSignal(session, 'node --version'));
  other();
  const release = activateWorkerPermissions(session, grant, stop.signal, true)!;
  assert.ok(activeWorkerGrant(session)?.permissions.autoSave);
  const command = workerCommandSignal(session, 'node --version');
  assert.ok(command && !command.aborted);
  revokeWorkerPermissions(['parent']);
  assert.ok(command.aborted && !check(text));
  release();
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
