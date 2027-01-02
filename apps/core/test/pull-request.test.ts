import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { PullView } from '../src/lib/server/live/pull-policy.ts';
import type { Job } from '../src/lib/server/live/pull-watch.ts';
useThrowawayHome('pulls');
const { directRequest, githubRepo, nextState, pushResult, completeDraft } =
  await import('../src/lib/server/live/pull-policy.ts');
const sha = 'a'.repeat(40);
const job: Job = {
  repo: 'orchard/maps',
  number: 7,
  branch: 'uuli/maps-a',
  base: 'main',
  merge: true,
  state: 'waiting',
  profile: 'example',
  account: '7',
  auto: false,
  until: Date.now() + 60000,
  sha
};
const view: PullView = {
  number: 7,
  headRefName: job.branch,
  headRefOid: sha,
  baseRefName: 'main',
  state: 'OPEN',
  isCrossRepository: false,
  isDraft: false,
  mergeStateStatus: 'CLEAN',
  reviewDecision: '',
  statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }]
};
const merged = 'd'.repeat(40);
const run = {
  id: 93,
  path: 'test.yml',
  event: 'push',
  head_branch: 'main',
  head_sha: merged,
  status: 'completed',
  conclusion: 'success'
};
let runs = [run];
let reads = 0;
let draftId: number | undefined = 19;
let merges = 0;
let current = view;
let user = '7';
let beforeView: (() => Promise<void>) | undefined;
const { activeMembership, updateBranch, checkUpdate } =
  await import('../src/lib/server/live/github.ts');
mock.module('../src/lib/server/live/github.ts', {
  namedExports: {
    account: async () => user,
    forgeOutput: async () =>
      JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: 'c'.repeat(40) } }),
    viewPull: async () => {
      await beforeView?.();
      return current;
    },
    mergePull: async () => {
      merges++;
      return { sha: merged };
    },
    pushRuns: async (j: Job) => {
      reads++;
      assert.equal(j.mergeSha, merged);
      return { total_count: runs.length, workflow_runs: runs };
    },
    includedDraft: async () => draftId
  }
});
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  namedExports: { ...mac, macCommandsAvailable: () => true }
});
const { memory } = await import('@uuli/memory');
const { createChat, getChat } = await import('../src/lib/server/chats.ts');
const { idOf } = await import('../src/lib/server/chat-models.ts');
const { save, pollPulls, load, stopWatch } = await import('../src/lib/server/live/pull-watch.ts');
// Complete module loading before the runner can tear down the temporary home.
const { chatStatus } = await import('../src/lib/chats/activity.ts');
test('Auto only skips review on an explicit matching request', () => {
  assert.ok(
    directRequest(
      'Go ahead and put the privacy lookup fix in a PR And then merge it once it goes green.',
      true
    )
  );
  assert.ok(directRequest('Open a pull request', false));
  for (const q of [
    'Open a PR and merge after all checks pass',
    'Create the PR then merge it if CI passes'
  ])
    assert.ok(directRequest(q, true));

  for (const q of [
    'Open a PR',
    'Do not open a PR',
    'Explain how to cut a PR',
    '"open a PR and merge when green"',
    'Create a PR but wait before merging',
    'Open a PR and merge if green unless I say otherwise'
  ])
    assert.ok(!directRequest(q, true));
  assert.ok(!directRequest('open a PR and merge when green', false));
});
test('only exact GitHub origins are accepted', () => {
  for (const url of [
    'https://github.com/orchard/maps.git',
    'git@github.com:orchard/maps.git',
    'ssh://git@github.com/orchard/maps'
  ])
    assert.equal(githubRepo(url), job.repo);
  for (const url of [
    'https://github.com.bad.test/orchard/maps',
    'https://github.com/../test',
    'git://github.com/orchard/maps',
    'file:///a',
    'https://github.com/owner/name?branch=x',
    'https://github.com/one/two\nhttps://github.com/one/two'
  ])
    assert.equal(githubRepo(url), undefined);
});
test('never merge without successful checks on the exact approved commit', () => {
  assert.equal(nextState({ ...job, merge: false }, view), 'green');
  assert.equal(nextState(job, view), 'confirming');
  const confirmed = { ...job, state: 'confirming' as const };
  assert.equal(nextState(confirmed, view), 'merge');
  assert.equal(
    nextState(
      { ...confirmed, step: 'checks', merge: false },
      { ...view, reviewDecision: 'REVIEW_REQUIRED' }
    ),
    'green'
  );
  assert.equal(nextState({ ...confirmed, step: 'create' }, view), 'green');
  const project = { ...confirmed, repo: 'uulicom/uuli' };
  assert.equal(nextState(project, view), 'waiting');
  assert.equal(
    nextState(project, {
      ...view,
      statusCheckRollup: [{ name: 'check', workflowName: 'Check', conclusion: 'SUCCESS' }]
    }),
    'merge'
  );
  for (const change of [
    { headRefOid: 'b'.repeat(40) },
    { baseRefName: 'release' },
    { isCrossRepository: true },
    { headRefName: 'other' },
    { number: 12 }
  ])
    assert.equal(nextState(confirmed, { ...view, ...change }), 'changed');
  for (const change of [
    { isDraft: true },
    { reviewDecision: 'CHANGES_REQUESTED' },
    { reviewDecision: 'REVIEW_REQUIRED' },
    { mergeStateStatus: 'DIRTY' },
    { mergeStateStatus: 'BLOCKED' }
  ])
    assert.equal(nextState(confirmed, { ...view, ...change }), 'review');
  for (const statusCheckRollup of [
    [],
    [{ state: 'PENDING' }],
    [{ conclusion: 'SKIPPED' }],
    [{ conclusion: 'NEUTRAL' }]
  ])
    assert.equal(nextState(confirmed, { ...view, statusCheckRollup }), 'waiting');
  assert.equal(
    nextState(confirmed, { ...view, statusCheckRollup: [{ conclusion: 'FAILURE' }] }),
    'failed'
  );
});
test('watch status stays separate from running answers and approvals', () => {
  assert.equal(chatStatus(false, false, false, [], false, false, 'waiting')?.group, 'Running');
  assert.equal(chatStatus(false, false, false, [], false, false, 'failed')?.group, 'Needs you');
  assert.equal(
    chatStatus(false, true, false, [], false, false, 'merged')?.label,
    'Approval needed'
  );
});
test('a persisted watch merges once, respects stop and never follows a new head or account', async () => {
  const mem = await memory();
  const agent = { cli: 'codex' as const };
  await mem.setSetting('access', { agent, liveReads: true, liveWrites: true, aiReadsText: true });
  const { id } = await createChat({});
  const start = () =>
    save(id, { ...job, step: 'merge', profile: idOf(agent), until: Date.now() + 60000 });
  await start();
  await pollPulls();
  assert.equal((await load(id))?.state, 'confirming');
  beforeView = async () => {
    beforeView = undefined;
    assert.ok(await stopWatch(id, 7, sha, 'confirming'));
  };
  await pollPulls();
  assert.equal((await load(id))?.state, 'stopped');
  await pollPulls();
  assert.equal(merges, 0);
  await start();
  await pollPulls();
  current = { ...view, headRefOid: 'b'.repeat(40) };
  await pollPulls();
  assert.equal((await load(id))?.state, 'changed');
  assert.equal(merges, 0);
  current = view;
  await start();
  user = '8';
  await pollPulls();
  assert.equal((await load(id))?.state, 'paused');
  assert.equal(merges, 0);
  user = '7';
  await save(id, {
    ...job,
    profile: idOf(agent),
    reviewedBase: 'b'.repeat(40),
    until: Date.now() + 60000
  });
  await pollPulls();
  await pollPulls();
  assert.equal((await load(id))?.state, 'review');
  assert.equal((await load(id))?.notice?.status, 'pending');
  await pollPulls();
  assert.equal((await load(id))?.notice?.status, 'blocked');
  assert.equal(merges, 0);
  await start();
  await pollPulls();
  await Promise.all([pollPulls(), pollPulls()]);
  await pollPulls();
  assert.equal(merges, 1);
  assert.equal((await load(id))?.state, 'merged');
  assert.equal((await load(id))?.notice?.state, 'merged');
});

test('monitoring uses the merged revision and cannot grant another merge', async () => {
  const agent = { cli: 'codex' as const };
  const { id } = await createChat({});
  const start = () =>
    save(id, { ...job, step: 'ci', profile: idOf(agent), until: Date.now() + 60000 });
  const count = merges;
  current = view;
  await start();
  await pollPulls();
  await pollPulls();
  assert.equal((await load(id))?.state, 'monitoring');
  assert.equal((await load(id))?.mergeSha, merged);
  runs = [{ ...run, conclusion: 'failure' }];
  await pollPulls();
  await pollPulls();
  assert.equal((await load(id))?.state, 'ciFailed');
  assert.equal((await load(id))?.notice?.state, 'ciFailed');
  assert.deepEqual(
    (await getChat(id))?.messages.map((m) => [m.role, m.text]),
    [['uuli', 'CI failed after PR #7 merged.']]
  );
  assert.equal(merges, count + 1);
  assert.equal(reads, 1);
  current = { ...view, state: 'MERGED', mergeCommit: { oid: merged } };
  await start();
  await pollPulls();
  assert.ok(await stopWatch(id, job.number, sha, 'monitoring'));
  await pollPulls();
  assert.equal((await load(id))?.state, 'ciStopped');
  assert.equal(reads, 1);
  await start();
  await pollPulls();
  const post = (await load(id))!;
  assert.equal(post.notice, undefined);
  runs = [run];
  await save(id, { ...post, mergedAt: Date.now() - 120000 });
  await pollPulls();
  assert.equal((await load(id))?.state, 'ciPassed');
  assert.equal((await load(id))?.notice?.state, 'ciPassed');
  await save(id, { ...post, mergedAt: Date.now() - 120000, repo: 'uulicom/uuli' });
  await pollPulls();
  assert.equal((await load(id))?.state, 'draftReady');
  assert.equal((await load(id))?.notice?.state, 'draftReady');
  runs = [{ ...run, conclusion: 'cancelled' }];
  draftId = undefined;
  await save(id, { ...post, mergedAt: Date.now() - 120000, repo: 'uulicom/uuli' });
  await pollPulls();
  const waiting = (await load(id))!;
  assert.equal(waiting.state, 'awaitingDraft');
  draftId = 34;
  await save(id, { ...waiting, retryAt: 0 });
  await pollPulls();
  assert.equal((await load(id))?.draftId, 34);
  assert.equal(merges, count + 1);
});

test('ambiguous, delayed, skipped and unrelated workflows cannot signal release readiness', () => {
  const result = (list: (typeof run)[], elapsed = 1000000) =>
    pushResult(
      { ...job, mergeSha: merged },
      { total_count: list.length, workflow_runs: list },
      elapsed
    ).state;
  assert.equal(result([], 1), 'monitoring');
  assert.equal(result([]), 'noCI');
  assert.equal(result([run], 200), 'monitoring');
  assert.equal(result([{ ...run, head_sha: sha }]), 'ciUnknown');
  assert.equal(result([{ ...run, event: 'pull_request' }]), 'ciUnknown');
  assert.equal(result([{ ...run, head_branch: 'test' }]), 'ciUnknown');
  assert.equal(result([run, { ...run, status: 'in_progress' }]), 'monitoring');
  assert.equal(result([run, { ...run, conclusion: 'cancelled' }]), 'ciSkipped');
  assert.equal(result([{ ...run, conclusion: 'skipped' }]), 'ciSkipped');
  assert.equal(result([run]), 'ciPassed');
  assert.equal(
    pushResult(
      { ...job, repo: 'uulicom/uuli', mergeSha: merged },
      { total_count: 1, workflow_runs: [run] },
      80000
    ).state,
    'noDraft'
  );
  const stem = 'Uuli-1.2.3-macOS-arm64-123-1';
  const assets = ['.dmg', '.models.json', '.app.tar.gz', '.app.tar.gz.sig']
    .map((ext) => stem + ext)
    .concat(['SHA256SUMS-123-1.txt', 'latest.json'])
    .map((name) => ({ name, state: 'uploaded', size: 25 }));
  const draft = { draft: true, tag_name: 'v1.2.3', target_commitish: merged, assets };
  assert.equal(completeDraft(draft), true);
  for (const partial of [
    { draft: false },
    { target_commitish: 'main' },
    { assets: assets.slice(1) },
    { assets: [...assets, assets[0]].map((a) => ({ ...a, size: 0 })) }
  ])
    assert.equal(completeDraft({ ...draft, ...partial }), false);
});

test('a PR update cannot target a fork, default branch, base, invalid ref or a closed PR', () => {
  const repo = { full_name: job.repo };
  const head = { repo, ref: 'fix/maps', sha };
  const pr = { head, base: { repo, ref: 'release' }, number: 7, state: 'open' };
  assert.deepEqual(updateBranch(pr, job.repo, 7, 'main'), { branch: head.ref, sha });
  for (const other of [
    { ...pr, state: 'closed' },
    { ...pr, number: 8 },
    { ...pr, head: { ...head, repo: { full_name: 'other/maps' } } },
    ...['main', 'release', '../other', '-f', 'x:y', 'x.lock', 'a b'].map((ref) => ({
      ...pr,
      head: { ...head, ref }
    }))
  ])
    assert.equal(updateBranch(other, job.repo, 7, 'main'), undefined);
});

test('the disposable Git hook checks the exact remote ref before sending objects', async () => {
  const { spawnSync } = await import('node:child_process');
  const ref = 'refs/heads/fix/maps';
  const line = 'HEAD ' + merged + ' ' + ref + ' ' + sha + '\n';
  for (const input of [
    line,
    line.replace(sha, '0'.repeat(40)),
    line.replace(sha, merged),
    line + line,
    line.replace(ref, 'refs/heads/main'),
    ''
  ]) {
    const r = spawnSync('/bin/sh', ['-c', checkUpdate], {
      env: { UULI_REVIEWED_HEAD: sha, UULI_REVIEWED_REF: ref },
      input: input || '\n',
      timeout: 2500
    });
    assert.ifError(r.error);
    assert.equal(r.status === 0, input === line, input);
  }
});

test('concurrent folder logins are private, verified and removed after use', async () => {
  const { githubEnv, withGithubLogin } = await import('../src/lib/server/live/github-profile.ts');
  const { readFileSync, existsSync } = await import('node:fs');
  const initial = process.env.GH_CONFIG_DIR;
  const paths = await Promise.all(
    ['orchard', 'meadow'].map((login) =>
      withGithubLogin(
        login,
        async () => ({ login }),
        async () => {
          const dir = githubEnv().GH_CONFIG_DIR!;
          const text = readFileSync(dir + '/hosts.yml', 'utf8');
          assert.match(text, new RegExp('user: "' + login + '"'));
          assert.doesNotMatch(text, /token|password/i);
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(githubEnv().GH_CONFIG_DIR, dir);
          return dir;
        }
      )
    )
  );
  assert.notEqual(paths[0], paths[1]);
  assert.ok(paths.every((dir) => !existsSync(dir)));
  assert.equal(process.env.GH_CONFIG_DIR, initial);
  assert.deepEqual(githubEnv(), {});
  let ran = false;
  for (const login of ['meadow', 'invalid\nname'])
    await assert.rejects(
      withGithubLogin(
        login,
        async () => ({ login: 'orchard' }),
        async () => {
          ran = true;
        }
      )
    );
  assert.equal(ran, false);
});

test('GitHub membership must be active for this organization and this authenticated account', () => {
  const reply = { state: 'active', org: 'Orchard', id: 42 };
  assert.ok(activeMembership(reply, 'orchard', '42'));
  for (const data of [
    null,
    {},
    { ...reply, state: 'pending' },
    { ...reply, id: '42' },
    { ...reply, org: 'Meadow' },
    { ...reply, id: 43 }
  ]) {
    assert.equal(activeMembership(data, 'orchard', '42'), false);
  }
});

test('failed checks refresh read-only across chats without adopting a new head', async () => {
  const agent = { cli: 'codex' as const };
  await (
    await memory()
  ).setSetting('access', { agent, liveReads: true, liveWrites: true, aiReadsText: true });
  const { id } = await createChat({});
  const other = (await createChat({})).id;
  const failed: Job = {
    ...job,
    profile: idOf(agent),
    until: Date.now() + 60000,
    state: 'failed',
    failedCount: 2,
    threadCount: 3
  };
  const count = merges;
  user = job.account;
  current = { ...view, headRefOid: 'b'.repeat(40) };
  await save(id, failed);
  await save(other, failed);
  await pollPulls();
  const changed = (await load(id))!;
  assert.equal(changed.state, 'changed');
  assert.equal(changed.sha, sha);
  assert.equal(changed.merge, false);
  assert.equal(changed.failedCount, undefined);
  assert.ok(await stopWatch(other, job.number, sha, 'changed'));
  current = { ...current, state: 'MERGED', mergeCommit: { oid: merged } };
  await pollPulls();
  assert.equal((await load(id))?.state, 'changed');
  await save(id, { ...changed, retryAt: 0 });
  await pollPulls();
  const result = await load(id);
  assert.equal(result?.state, 'merged');
  assert.equal(result?.mergeSha, merged);
  assert.equal(result?.threadCount, undefined);
  assert.equal(await load(other), null);
  assert.equal(merges, count);
  current = view;
});

test('explicit CI authorization survives a failed check and merges once on the exact head', async () => {
  const { id } = await createChat({});
  const start = {
    ...job,
    step: 'ci' as const,
    profile: idOf({ cli: 'codex' }),
    until: Date.now() + 60000
  };
  const { pullProgress } = await import('../src/lib/chats/pull-status.ts');
  const count = merges;
  current = { ...view, statusCheckRollup: [{ conclusion: 'FAILURE' }] };
  await save(id, start);
  await pollPulls();
  const suspended = (await load(id))!;
  assert.equal(suspended.suspendedSha, sha);
  assert.match(pullProgress(suspended), /suspended/);
  const { suspendedWatch } = await import('../src/lib/chats/pull-status.ts');
  assert.ok(suspendedWatch(suspended));
  await pollPulls();
  const delayed = (await load(id))!;
  assert.ok(delayed.retryAt! > Date.now());
  assert.ok(await stopWatch(id, 7, sha, 'failed'));
  assert.equal((await load(id))?.state, 'stopped');
  assert.equal((await load(id))?.suspendedSha, undefined);
  const audit = await (
    await memory()
  ).db.query("select decision from approval_history where chat_id=$1 and category='pull-request'", [
    id
  ]);
  assert.deepEqual(audit.rows, [{ decision: 'revoked' }]);
  await save(id, suspended);
  current = { ...view, headRefOid: 'b'.repeat(40) };
  await pollPulls();
  assert.equal((await load(id))?.suspendedSha, undefined);
  assert.equal(merges, count);
  await save(id, suspended);
  current = view;
  await pollPulls();
  assert.equal((await load(id))?.state, 'confirming');
  await Promise.all([pollPulls(), pollPulls()]);
  assert.equal(merges, count + 1);
  assert.equal((await load(id))?.mergeSha, merged);
  assert.equal((await load(id))?.state, 'monitoring');
  assert.ok(await stopWatch(id, 7, sha, 'monitoring'));
  assert.match(pullProgress({ ...start, state: 'changed' }), /approve/);
  assert.match(pullProgress({ ...start, state: 'ciPassed' }), /Complete/);
});

test('a transient read retries without a merge and red final verification keeps the approved stage', async () => {
  const { id } = await createChat({});
  const count = merges;
  current = view;
  await save(id, {
    ...job,
    step: 'merge',
    profile: idOf({ cli: 'codex' }),
    until: Date.now() + 60000
  });
  beforeView = async () => {
    beforeView = undefined;
    throw Error('read timeout');
  };
  await pollPulls();
  const retry = (await load(id))!;
  assert.equal(retry.errors, 1);
  assert.ok(retry.retryAt);
  await save(id, { ...retry, retryAt: 0 });
  await pollPulls();
  assert.equal((await load(id))?.state, 'confirming');
  let reads = 0;
  beforeView = async () => {
    if (++reads === 2) current = { ...view, statusCheckRollup: [{ conclusion: 'FAILURE' }] };
  };
  await pollPulls();
  beforeView = undefined;
  await pollPulls();
  assert.equal((await load(id))?.suspendedSha, sha);
  assert.equal(merges, count);
  assert.ok(await stopWatch(id, 7, sha, 'failed'));
  current = view;
});

test('restart reconciles an uncertain merge by reading the same PR without retrying', async () => {
  const { id } = await createChat({});
  const count = merges;
  await save(id, {
    ...job,
    state: 'uncertain',
    merge: false,
    step: 'ci',
    profile: idOf({ cli: 'codex' }),
    until: Date.now() + 60000
  });
  current = view;
  await pollPulls();
  const open = (await load(id))!;
  assert.equal(open.state, 'uncertain');
  assert.ok(open.retryAt! > Date.now());
  current = { ...view, state: 'MERGED', mergeCommit: { oid: merged } };
  await pollPulls();
  assert.deepEqual(await load(id), open);
  await save(id, { ...open, retryAt: 0 });
  current = { ...current, headRefOid: 'f'.repeat(40) };
  await pollPulls();
  assert.equal((await load(id))?.state, 'uncertain');
  assert.equal((await load(id))?.sha, sha);
  await save(id, { ...open, retryAt: 0 });
  current = { ...view, state: 'MERGED', mergeCommit: { oid: merged } };
  await pollPulls();
  assert.equal((await load(id))?.mergeSha, merged);
  assert.equal(merges, count);
  assert.ok(await stopWatch(id, 7, sha, 'monitoring'));
  current = view;
});

test('parent repairs cannot cross into another Team run', async () => {
  const { repairBarrier } = await import('../src/lib/server/chat-continuation.ts');
  const messages = [
    { id: 'request', role: 'you', text: 'Open a PR', trail: { teamRun: 'orchard' } }
  ];
  assert.equal(repairBarrier(messages, 'request'), 'team');
  assert.equal(repairBarrier(messages, 'request', 'orchard'), undefined);
  assert.equal(repairBarrier(messages, 'request', 'other'), 'team');
});

test('legacy failures without an explicit stage stay read-only and a late refresh cannot restore a dismissed PR', async () => {
  const { id } = await createChat({});
  const failed: Job = {
    ...job,
    profile: idOf({ cli: 'codex' }),
    until: Date.now() + 60000,
    state: 'failed'
  };
  const count = merges;
  current = { ...view, statusCheckRollup: [{ conclusion: 'FAILURE' }] };
  await save(id, { ...failed, state: 'waiting' });
  await pollPulls();
  assert.equal((await load(id))?.state, 'failed');
  assert.equal((await load(id))?.merge, false);
  current = view;
  await pollPulls();
  assert.equal((await load(id))?.state, 'green');
  assert.equal((await load(id))?.merge, false);
  await save(id, failed);
  beforeView = async () => {
    beforeView = undefined;
    assert.ok(await stopWatch(id, job.number, sha, 'failed'));
  };
  await pollPulls();
  assert.equal(await load(id), null);
  current = { ...view, state: 'MERGED', baseRefName: 'other' };
  await save(id, failed);
  await pollPulls();
  assert.equal((await load(id))?.state, 'paused');
  current = view;
  await save(id, { ...failed, until: 0 });
  await pollPulls();
  assert.deepEqual(await load(id), { ...failed, until: 0 });
  assert.equal(merges, count);
});

test('an existing draft or conflict follows an external merge without adopting its new revision', async () => {
  const { id } = await createChat({});
  const review: Job = {
    ...job,
    step: 'merge',
    state: 'review',
    profile: idOf({ cli: 'codex' }),
    until: Date.now() + 900000,
    threadCount: 2
  };
  const count = merges;
  user = job.account;
  await save(id, review);
  current = { ...view, isDraft: true };
  await pollPulls();
  const draft = (await load(id))!;
  assert.equal(draft.state, 'review');
  assert.equal(draft.merge, false);
  assert.ok(draft.retryAt);
  current = { ...view, headRefOid: 'e'.repeat(40) };
  await pollPulls();
  assert.deepEqual(await load(id), draft);
  await save(id, { ...draft, retryAt: 0 });
  await pollPulls();
  const moved = (await load(id))!;
  assert.equal(moved.state, 'changed');
  assert.equal(moved.afterFailure, undefined);
  current = { ...current, state: 'MERGED', mergeCommit: { oid: merged } };
  await save(id, { ...moved, retryAt: 0 });
  await pollPulls();
  const result = (await load(id))!;
  assert.equal(result.state, 'merged');
  assert.equal(result.mergeSha, merged);
  assert.equal(result.sha, sha);
  assert.equal(result.threadCount, undefined);
  assert.equal(result.notice, undefined);
  assert.equal(result.merge, false);
  assert.equal(result.afterReview, undefined);
  assert.equal(merges, count);
  current = view;
});

test('a cleared review stays read-only through pending checks, green and external closure', async () => {
  const { id } = await createChat({});
  const count = merges;
  await save(id, {
    ...job,
    state: 'review',
    profile: idOf({ cli: 'codex' }),
    until: Date.now() + 900000
  });
  for (const [state, remote] of [
    ['waiting', { ...view, statusCheckRollup: [] }],
    ['green', view],
    ['closed', { ...view, state: 'CLOSED' }]
  ] as const) {
    current = { ...remote, statusCheckRollup: [...remote.statusCheckRollup] };
    await save(id, { ...(await load(id))!, retryAt: 0 });
    await pollPulls();
    assert.equal((await load(id))?.state, state);
    assert.equal((await load(id))?.merge, false);
  }
  assert.equal(merges, count);
  current = view;
});
