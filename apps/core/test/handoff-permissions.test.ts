import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateWorkerPermissions,
  approvedStarter,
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
