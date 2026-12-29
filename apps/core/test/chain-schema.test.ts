import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatBatch, ChatSelection } from '#lib/permits/types.ts';
import { reviewSelection, workerPermissionProposal } from '#lib/server/workflows/chain-schema.ts';
import { matchesWorkerCommand } from '#lib/server/live/worker-commands.ts';

const tasks = [{ title: 'Survey', brief: 'Check the form' }];
const proposedPermissions = {
  commands: true,
  autoSave: true,
  commandPrefixes: ['npm test', 'node --test']
};
const batch: ChatBatch = {
  provider: 'Codex',
  tasks,
  base: 'main',
  developer: 'isolated',
  proposedPermissions
};
const selection: ChatSelection = {
  selected: [0],
  worktrees: true,
  commands: true,
  autoSave: true,
  commandPrefixes: ['  node  --test ', 'npm run check-types']
};

test('only the reviewed choices can grant permissions, in isolated flat and ordered work', () => {
  const chain = [
    {
      agentId: 'builder',
      role: 'build',
      goal: 'Build',
      gate: 'auto',
      workspace: 'new_worktree',
      mode: 'ask'
    },
    {
      agentId: 'builder',
      role: 'verify',
      goal: 'Test',
      gate: 'auto',
      workspace: 'shared_worktree',
      mode: 'ask'
    }
  ] as const;
  for (const ordered of [true, false]) {
    const card: ChatBatch = ordered
      ? {
          ...batch,
          tasks: [{ ...tasks[0], chain: [...chain] }],
          specialists: [{ id: 'builder', label: 'Builder', instructions: '' }]
        }
      : batch;
    const reviewed = { ...selection, ...(ordered && { chains: [chain] }) };
    const developer = { ...reviewed, worktrees: false, developer: true };
    for (const choice of [reviewed, developer]) {
      const result = reviewSelection(card, choice);
      assert.ok(result?.autoSave && result.commands);
      assert.deepEqual(result.commandPrefixes, ['node --test', 'npm run check-types']);
      const declined = reviewSelection(card, {
        ...choice,
        commands: false,
        autoSave: false,
        commandPrefixes: undefined
      });
      assert.ok(declined && !declined.autoSave && !declined.commands && !declined.commandPrefixes);
    }
    assert.equal(reviewSelection(card, undefined), undefined);
    assert.equal(reviewSelection(card, { ...reviewed, worktrees: false }), undefined);
    assert.equal(reviewSelection({ ...card, developer: 'direct' }, developer), undefined);
    assert.equal(reviewSelection(card, { ...reviewed, commands: false }), undefined);
  }
});

test('Auto shortcuts require a selected Auto worker and isolated Developer Mode', () => {
  const card = {
    ...batch,
    specialists: [{ id: 'worker', label: 'Builder', preferred: 'auto' as const, instructions: '' }]
  };
  const choice = {
    ...selection,
    specialists: ['worker'],
    modes: ['auto'],
    developer: true,
    worktrees: false,
    autoCommands: true,
    autoEdits: true
  };
  assert.ok(reviewSelection(card, choice)?.autoCommands);
  const limited = reviewSelection(card, { ...choice, autoCommands: false, autoEdits: false });
  assert.equal(limited?.autoCommands, false);
  assert.equal(limited?.autoEdits, false);
  assert.equal(reviewSelection(card, { ...choice, modes: ['ask'] }), undefined);
  assert.equal(reviewSelection(card, { ...choice, autoCommands: 'true' }), undefined);
  assert.equal(reviewSelection(card, { ...choice, developer: false, worktrees: true }), undefined);
  assert.equal(reviewSelection({ ...card, developer: 'direct' }, choice), undefined);
  assert.equal(reviewSelection(card, { ...choice, starterPackage: true }), undefined);
  assert.equal(workerPermissionProposal.safeParse({ autoCommands: true }).success, false);
  assert.equal(workerPermissionProposal.safeParse({ autoPreviews: true }).success, false);
  assert.equal(reviewSelection(card, choice)?.autoPreviews, undefined);
  const preview = { ...choice, autoPreviews: true };
  assert.equal(reviewSelection(card, preview)?.autoPreviews, true);
  assert.equal(reviewSelection(card, { ...preview, autoPreviews: false })?.autoPreviews, false);
  assert.equal(reviewSelection(card, { ...preview, autoPreviews: 'true' }), undefined);
  assert.equal(reviewSelection(card, { ...preview, autoCommands: false }), undefined);
  assert.equal(reviewSelection(card, { ...preview, modes: ['plan'] }), undefined);
  assert.equal(reviewSelection({ ...card, developer: 'direct' }, preview), undefined);
  assert.equal(
    reviewSelection({ ...card, tasks: [{ ...tasks[0], preview: true }] }, preview),
    undefined
  );

  const step = {
    agentId: 'worker',
    role: 'build',
    goal: 'Build',
    gate: 'auto',
    workspace: 'new_worktree',
    mode: 'auto'
  } as const;
  const ordered = { ...card, tasks: [{ ...tasks[0], chain: [step] }] };
  assert.equal(reviewSelection(ordered, { ...preview, chains: [[step]] })?.autoPreviews, true);
  assert.equal(
    reviewSelection(ordered, { ...preview, chains: [[{ ...step, mode: 'plan' }]] }),
    undefined
  );
});

test('proposals and final review reject dangerous commands and ambiguous prefixes', () => {
  for (const value of [
    'sudo',
    'git push',
    'git commit',
    'gh pr merge',
    'curl',
    'ssh',
    'rm -rf ./dir',
    'npm install',
    'npm run deploy',
    'npm test;',
    'npm test | grep foo',
    'npm test && echo ok',
    'npm test &',
    'npm test || exit',
    'npm test $(echo ok)',
    'npm test `pwd`',
    'npm test >out',
    'npm test <file',
    'npm test\n',
    'node --test --require file.js',
    'node --test ../other.js',
    'node --test /tmp/file.js',
    'npm test --prefix ../repo',
    'npm test\u200b'
  ]) {
    assert.equal(
      workerPermissionProposal.safeParse({ commands: true, commandPrefixes: [value] }).success,
      false,
      value
    );
    assert.equal(
      reviewSelection(batch, { ...selection, commandPrefixes: [value] }),
      undefined,
      value
    );
    assert.equal(matchesWorkerCommand(value), false, value);
  }
  assert.equal(
    workerPermissionProposal.safeParse({ ...proposedPermissions, reason: 'Run the unit tests.' })
      .success,
    true
  );
  assert.equal(
    workerPermissionProposal.safeParse({ ...proposedPermissions, trusted: true }).success,
    false
  );
  for (const commandPrefixes of [
    [],
    Array(13).fill('npm test'),
    [null],
    ['node --test ' + 'a'.repeat(118) + '.js']
  ])
    assert.equal(reviewSelection(batch, { ...selection, commandPrefixes }), undefined);
});

test('prefixes match whole tokens and revalidate all arguments', () => {
  assert.ok(matchesWorkerCommand('node   --test test/form.test.js', ['node --test']));
  assert.ok(matchesWorkerCommand('npm run check-types'));
  assert.ok(matchesWorkerCommand('npm test -- --runInBand test/unit.ts', ['npm test']));
  for (const cmd of [
    'node --testing',
    'node --test --import=foo',
    'npm test',
    'node --test a.js; git push',
    'node --test a.js\nrm a.js'
  ])
    assert.ok(!matchesWorkerCommand(cmd, ['node --test']), cmd);
});

test('a managed ACP worker may plan or ask, never inherit automatic modes from the folder', () => {
  const specialist = {
    id: 'reviewer',
    label: 'Reviewer',
    instructions: '',
    managedOnly: true,
    preferred: 'plan' as const
  };
  const card = { ...batch, specialists: [specialist] };
  const chosen = { ...selection, developer: true, worktrees: false, specialists: ['reviewer'] };
  for (const mode of ['ask', 'plan', 'approve', 'edits', 'auto'] as const) {
    const allowed = ['ask', 'plan'].includes(mode);
    assert.equal(!!reviewSelection(card, { ...chosen, modes: [mode] }), allowed);
    const step = {
      agentId: 'reviewer',
      role: 'verify',
      goal: 'Review',
      gate: 'pause',
      workspace: 'new_worktree',
      mode
    } as const;
    const ordered = { ...card, tasks: [{ ...tasks[0], chain: [step] }] };
    assert.equal(!!reviewSelection(ordered, { ...chosen, chains: [[step]] }), allowed);
  }
});
