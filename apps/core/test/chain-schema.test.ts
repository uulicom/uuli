import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatBatch } from '#lib/permits/types.ts';
import { reviewSelection, workerPermissionProposal } from '#lib/server/workflows/chain-schema.ts';
import { matchesWorkerCommand } from '#lib/server/live/worker-commands.ts';

import {
  baseLabel,
  initialAccess,
  profileName,
  reviewIssue,
  reviewedScope,
  teamMode,
  teamProfiles
} from '#lib/permits/run-access.ts';
import { reviewEnvelope, requireScope } from '#lib/server/workflows/envelope.ts';

const project = '~/Uuli/Projects/garden';
const primary = { cli: 'codex' as const, profileId: 'garden' };
const other = { cli: 'codex', profileId: 'work' };
const envelope = reviewedScope(
  initialAccess({ project, canElevate: true }, ['ask', 'auto'], 'main'),
  [primary]
);
const batch: ChatBatch = {
  provider: 'Codex',
  tasks: [
    { title: 'Survey', brief: 'Check the form' },
    { title: 'Polish', brief: 'Make labels' }
  ],
  envelope,
  developer: 'isolated'
};

test('review labels abbreviate exact branch pins and never fall back to hidden identifiers', () => {
  const sha = '1234567890abcdef'.repeat(4);
  const baseBranch = 'feature/design@v2@' + sha;
  assert.equal(baseLabel('HEAD'), 'Current checkout');
  assert.equal(baseLabel('feature/design@v2'), 'feature/design@v2');
  assert.equal(baseLabel(baseBranch), 'feature/design@v2@1234567890');
  assert.equal(baseLabel(sha), '1234567890');
  assert.equal(
    reviewedScope(initialAccess({ project }, ['ask'], baseBranch), [primary]).project?.baseBranch,
    baseBranch
  );
  assert.equal(profileName(primary, [{ ...primary, label: 'Garden' }]), 'Codex · Garden');
  assert.equal(profileName(primary, []), 'Codex · Unavailable profile');
});

test('review is bound to the complete roster, and retired permission fields never grant access', () => {
  const choice = { selected: [0, 1], envelope };
  const old = {
    developer: true,
    autoCommands: true,
    commands: true,
    autoSave: true,
    worktrees: false,
    commandPrefixes: ['npm test']
  };
  assert.deepEqual(reviewSelection(batch, { ...choice, ...old }), {
    ...choice,
    worktrees: true,
    commands: false,
    autoSave: false
  });
  for (const selected of [[], [1], [1, 0], [0, 0], [0, 1, 2], null]) {
    assert.equal(reviewSelection(batch, { selected, envelope }), undefined);
  }
  assert.equal(reviewSelection(batch, old), undefined);
  assert.equal(reviewSelection({ ...batch, envelope: undefined }, choice), undefined);
  assert.equal(reviewSelection(batch, undefined), undefined);
});

test('a team can only approve its project, base, version, access level and listed profiles', () => {
  const review = (patch: Partial<typeof envelope>, auto = true) =>
    reviewEnvelope({ ...envelope, ...patch }, envelope, [primary, other], auto);
  assert.equal(teamMode(review({})), 'auto');
  assert.throws(() => review({}, false));
  assert.equal(teamMode(review({ posture: 'ask' }, false)), 'ask');
  for (const patch of [
    { posture: 'ask', allowPackageInstalls: false },
    { posture: 'plan', allowLocalPreviews: false, allowPackageInstalls: false },
    { posture: 'plan', allowLocalPreviews: true },
    { allowDependencySetup: true },
    { version: 2 },
    { project: undefined },
    { project: { path: 'other', baseBranch: 'main' } },
    { project: { path: project, baseBranch: 'other' } },
    { posture: 'ask', allowDependencySetup: true },
    { posture: 'plan', allowDependencySetup: true },
    { approvedProviders: [] },
    { approvedProviders: [{ ...primary, profileId: 'unlisted' }] },
    { approvedProviders: [{ ...primary, cli: 'claude' }] }
  ] satisfies Partial<typeof envelope>[]) {
    assert.throws(() => review(patch));
  }
  assert.throws(() => requireScope(envelope, { ...other, mode: 'plan' }, 1, 0));
  assert.doesNotThrow(() =>
    requireScope(review({ approvedProviders: [primary, other] }), { ...other, mode: 'ask' }, 1, 0)
  );
});

test('desktop amendments preserve install decisions without upgrading older approvals', () => {
  for (const allowPackageInstalls of [true, false, undefined]) {
    const scope = reviewedScope({ ...envelope, version: 2 }, [primary], true, {
      ...envelope,
      allowPackageInstalls
    });
    assert.equal(scope.allowPackageInstalls, allowPackageInstalls ?? false);
  }
});

test('Plan cannot start a preview. Auto requires an isolated project and explicit preference', () => {
  for (const scope of [
    initialAccess({}, ['auto']),
    initialAccess({ project, canElevate: true }, ['plan'])
  ]) {
    const plan = reviewedScope(scope, [primary]);
    assert.equal(teamMode(plan), 'plan');
    assert.equal(plan.allowLocalPreviews, false);
    assert.throws(() => requireScope(plan, { ...primary, mode: 'ask' }, 1, 0));
  }
  assert.equal(initialAccess({ project }, ['auto']).posture, 'ask');
  const research = reviewedScope(initialAccess({}, ['plan']), [primary]);
  assert.throws(() => reviewEnvelope({ ...research, posture: 'ask' }, research, [primary], true));
  const model = { model: '', effort: '' };
  const profile = {
    cli: primary.cli,
    id: primary.profileId,
    label: 'Garden',
    models: [],
    inherited: model,
    saved: model
  };
  const profiles = teamProfiles([
    profile,
    { ...profile, limited: true },
    { ...profile, chatOnly: true },
    { ...profile, signInId: 'pending' }
  ]);
  assert.deepEqual(profiles, [{ ...primary, label: 'Garden' }]);
  assert.deepEqual(
    reviewedScope({ ...envelope, approvedProviders: [other] }, [primary, primary])
      .approvedProviders,
    [primary, other]
  );
});

test('the launch card and the server agree on concurrency and optional budget bounds', () => {
  for (const patch of [
    { maxConcurrency: 0 },
    { maxConcurrency: 17 },
    { maxConcurrency: 1.5 },
    { softBudget: { maxWorkers: 0 } },
    { softBudget: { maxWorkers: 101 } },
    { softBudget: { maxMinutes: 0 } },
    { softBudget: { maxMinutes: 1441 } }
  ]) {
    const invalid = { ...envelope, ...patch };
    assert.ok(reviewIssue(invalid));
    assert.throws(() => reviewEnvelope(invalid, envelope, [primary], true));
  }
  assert.ok(reviewIssue({ ...envelope, softBudget: { maxWorkers: 1 } }, 2));
  const valid = {
    ...envelope,
    maxConcurrency: 16,
    softBudget: { maxWorkers: 100, maxMinutes: 1440 }
  };
  assert.equal(reviewIssue(valid, 2), '');
  assert.deepEqual(reviewEnvelope(valid, envelope, [primary], true), valid);
});

const proposedPermissions = {
  commands: true,
  autoSave: true,
  commandPrefixes: ['npm test', 'node --test']
};
test('command proposals reject dangerous commands and ambiguous prefixes', () => {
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
    assert.equal(
      workerPermissionProposal.safeParse({ commands: true, commandPrefixes }).success,
      false
    );
  assert.equal(workerPermissionProposal.safeParse({ autoCommands: true }).success, false);
  assert.equal(workerPermissionProposal.safeParse({ autoPreviews: true }).success, false);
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
