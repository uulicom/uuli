import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import type { Session } from '../src/lib/server/live/session.ts';
import type { PullView } from '../src/lib/server/live/pull-policy.ts';
useThrowawayHome('publish');
const mac = await import('../src/lib/server/live/mac-command.ts');
const git = await import('../src/lib/server/live/commit.ts');
const trees = await import('../src/lib/server/live/worktree.ts');
const mode = await import('../src/lib/server/live/mode.ts');
const { idOf, chatChoiceKey } = await import('../src/lib/server/chat-models.ts');
const { memory } = await import('@uuli/memory');
const { recordStart, recordDone, steps } = await import('../src/lib/server/live/journal.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
let session: Session;
let sha = 'a'.repeat(40);
const parent = 'b'.repeat(40);
const branch = 'uuli/orchard-123';
const calls: string[] = [];
let remote = parent;
let login = '7';
let beforePush: (() => void | Promise<void>) | undefined;
let losePushReply = false;
let unavailableTip = false;
let afterRead: (() => Promise<void>) | undefined;
const absent = '0'.repeat(40);
let managed = absent;
let unrelated: string | undefined;
let reviewed: Partial<PullView> = {};
const leases: (string | undefined)[] = [];
mock.module('../src/lib/server/live/mac-command.ts', {
  namedExports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/mode.ts', {
  namedExports: { ...mode, effectiveSession: async () => session }
});
mock.module('../src/lib/server/live/worktree.ts', {
  namedExports: {
    ...trees,
    commonDir: () => '/tmp/git',
    linked: () => true,
    pristine: async () => true,
    checkoutFetched: async () => true,
    previewHead: async () => sha
  }
});
mock.module('../src/lib/server/live/commit.ts', {
  namedExports: {
    ...git,
    checkout: async () => ({ branch: session.worktree?.branch ?? branch, parent: sha }),
    nativeRange: async (_folder: string, _head: string, base = parent) =>
      _head === unrelated || base === unrelated
        ? undefined
        : {
            base,
            count: '2',
            paths: '"map.md"'
          }
  }
});
mock.module('../src/lib/server/live/github.ts', {
  namedExports: {
    origin: async () => 'orchard/maps',
    fetchPull: async (_common: string, _repo: string, num: number) => (num === 7 ? remote : sha),
    account: async () => login,
    signedInUser: async () => ({ id: login, login: 'mapmaker' }),
    updateTarget: async () => ({ branch: 'fix/paths', sha: remote }),
    destination: async () => 'main',
    viewPull: async () => {
      const view = {
        number: 42,
        state: 'OPEN',
        isCrossRepository: false,
        headRefName: session.worktree?.branch,
        headRefOid: managed,
        baseRefName: 'main',
        statusCheckRollup: [],
        ...reviewed
      };
      await afterRead?.();
      return view;
    },
    forgeOutput: async (_tool: string, args: string[]) => {
      if (args[1] === 'repos/orchard/maps/git/ref/heads/' + encodeURIComponent(branch)) {
        if (unavailableTip) throw Error('Unavailable');
        return JSON.stringify({
          ref: 'refs/heads/' + branch,
          object: { type: 'commit', sha: managed }
        });
      }
      if (args[0] === 'api' && args[1].endsWith('/check-runs?per_page=100'))
        return JSON.stringify([{ id: 3, head_sha: sha, conclusion: 'failure' }]);
      if (args[0] === 'run' && args.includes('--log-failed')) return 'Map test failed';
      throw Error('Unexpected request');
    },
    compareBase: async (_repo: string, _base: string, base: string) => base === parent,
    push: async (_common: string, _repo: string, head: string, ref: string, expected?: string) => {
      await beforePush?.();
      if (expected && ref === 'fix/paths') {
        if (expected !== remote) throw new Error('changed');
        remote = head;
      } else {
        leases.push(expected);
        if (expected !== managed) throw Error('Branch moved');
        managed = head;
      }
      calls.push('push ' + head + ' ' + ref);
      if (losePushReply) throw Error('Lost response');
    },
    mergePull: async () => {
      calls.push('merge');
      return { sha: 'e'.repeat(40) };
    },
    openPull: async () => {
      calls.push('open');
      return 42;
    }
  }
});
const { createChat } = await import('../src/lib/server/chats.ts');
const { publish, directUpdate, planPulls } = await import('../src/lib/server/live/pull-request.ts');
const { load, stopWatch, save, pollPulls } = await import('../src/lib/server/live/pull-watch.ts');
test('publish only the journaled commit, require review on ambiguity, reject stale heads and avoid duplicate PRs', async () => {
  const mem = await memory();
  const agent = { cli: 'codex' as const };
  const profile = idOf(agent);
  await mem.setSetting('access', { agent, liveReads: true, liveWrites: true, aiReadsText: true });
  const { id: chat } = await createChat({});
  await mem.setSetting(chatChoiceKey(chat), { profile, mode: 'auto' });
  session = {
    id: 'test',
    chat,
    folder: '/tmp/orchard',
    worktree: { branch, folder: '/tmp/orchard', common: '/tmp/git' },
    commandsFine: true,
    preset: { mode: 'auto', profile }
  } as Session;
  const signal = AbortSignal.timeout(12000);
  const turn = {
    chat,
    agent,
    signal,
    write: {
      chat,
      session,
      typed: 'How about sharing this?',
      macCommand: { signal, decision: () => {} }
    }
  } as unknown as LiveTurn;
  const { checkoutPull } = await import('../src/lib/server/live/checkout-pull.ts');
  const { previewAllowed } = await import('../src/lib/server/live/preview-approval.ts');
  assert.ok(await previewAllowed(turn));
  assert.equal(
    await previewAllowed({
      ...turn,
      write: { ...turn.write!, session: { ...session, chat: 'other' } }
    }),
    false
  );
  for (const allowed of [false, true]) {
    const checkout = checkoutPull(turn, 829);
    for (let n = 0; n < 100 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 20));
    const card = permitAsks()[0];
    assert.equal(card?.local?.preview, 'checkout-pr');
    assert.ok(answerPermit(card.id, card.code, allowed));
    const reply = await checkout;
    assert.equal(reply.actionOutcome, allowed ? 'changed' : undefined);
    assert.match(reply.notes[0], allowed ? /Checked out PR #829/ : /not approved/);
  }
  const call = () => publish(turn, 'Update map labels', 'merge');
  assert.match((await call()).notes.join(' '), /First commit/);
  const step = recordStart({
    chat,
    set: 'work',
    path: session.folder,
    kind: 'commit',
    before: null,
    after: null,
    bytes: 0
  });
  recordDone(step.id, true, { commit: { sha, branch, parent } });
  const pending = call();
  for (let n = 0; n < 100 && !permitAsks().length; n++) await new Promise((r) => setTimeout(r, 20));
  const card = permitAsks()[0];
  assert.ok(card?.local?.pullRequest);
  assert.ok(card.fields.some((f) => f.value === sha));
  sha = 'c'.repeat(40);
  assert.ok(!answerPermit(card.id, card.code, true));
  assert.ok(!answerPermit(card.id, card.code, true, undefined, undefined, 'release'));
  assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'merge'));
  assert.match((await pending).notes.join(' '), /changed/);
  assert.deepEqual(calls, []);
  sha = 'a'.repeat(40);
  for (const stage of ['create', 'checks', 'ci'] as const) {
    const pendingChoice = call();
    for (let n = 0; n < 100 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 20));
    const question = permitAsks()[0];
    assert.equal(question.local?.pullRequest?.suggested, 'merge');
    assert.ok(answerPermit(question.id, question.code, true, undefined, undefined, stage));
    const answer = await pendingChoice;
    assert.match(answer.notes.join(' '), /PR #42/);
    assert.equal(answer.actionOutcome, 'changed');
    const job = await load(chat);
    assert.equal(job?.step, stage);
    assert.equal(job?.state, stage === 'create' ? 'created' : 'waiting');
    assert.equal(job?.merge, stage === 'ci');
    assert.equal(
      (
        await mem.db.query(
          'select * from approval_history where chat_id=$1 and category=$2 and decision=$3',
          [chat, 'pull-request:' + stage, 'allowed']
        )
      ).rows.length,
      1
    );
    if (job?.state === 'waiting') assert.ok(await stopWatch(chat, 42, sha, 'waiting'));
  }
  calls.length = 0;
  turn.write!.typed = 'Open a PR and merge when green';
  assert.match(
    (await publish({ ...turn }, 'Update map labels', 'merge')).notes.join(' '),
    /PR #42/
  );
  // Rescoping the same reviewed revision does not republish or open a duplicate.
  assert.deepEqual(calls, []);
  assert.deepEqual(leases, [absent]);
  assert.ok(steps().find((s) => s.id === step.id)?.published);
  assert.equal((await load(chat))?.merge, true);
  assert.match((await call()).notes.join(' '), /Already watching/);
  assert.equal(calls.length, 0);
});

test('direct push intent only authorizes this PR and never arbitrary commands', () => {
  for (const request of [
    'Push changes to GitHub',
    'push',
    'Please push my PR changes to github.',
    'Commit and push these changes to PR #7'
  ])
    assert.ok(directUpdate(request, 7, true), request);
  assert.ok(directUpdate('push to PR #7', 7, false));
  for (const request of [
    'Push to PR 70',
    'do not push',
    'can I push?',
    'push then merge',
    'force push',
    'push to main',
    '"push"',
    'push --all'
  ])
    assert.equal(directUpdate(request, 7, true), false, request);
  assert.equal(directUpdate('push', 7, false), false);
  for (const variable of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    assert.ok(mac.usesGitHubLogin({ executable: '/opt/homebrew/bin/gh', variable, args: [] }));
    assert.ok(!mac.usesGitHubLogin({ executable: '/opt/bin/tool', variable, args: [] }));
  }
});

async function fixture(ref = branch) {
  calls.length = 0;
  leases.length = 0;
  losePushReply = false;
  unavailableTip = false;
  managed = absent;
  reviewed = {};
  remote = parent;
  login = '7';
  beforePush = undefined;
  const agent = { cli: 'claude' as const };
  const profile = idOf(agent);
  const mem = await memory();
  await mem.setSetting('access', { agent, liveReads: true, liveWrites: true, aiReadsText: true });
  const { id: chat } = await createChat({});
  await mem.setSetting(chatChoiceKey(chat), { profile, mode: 'auto' });
  session = {
    id: 'test',
    chat,
    folder: '/tmp/orchard',
    worktree: { branch: ref, folder: '/tmp/orchard', common: '/tmp/git' },
    commandsFine: true,
    fetchesFine: new Date().toISOString(),
    preset: { mode: 'auto', profile }
  } as Session;
  const signal = AbortSignal.timeout(15000);
  const receipts: string[] = [];
  const prompts: string[] = [];
  const turn = {
    chat,
    agent,
    signal,
    mode: 'auto',
    write: {
      chat,
      session,
      directPush: 'Push my changes to PR #7',
      macCommand: { signal, decision: (text: string) => receipts.push(text) }
    }
  } as unknown as LiveTurn;
  turn.ask = async ([q]) => {
    prompts.push(q.question);
    return [['Keep changes local']];
  };
  await (
    await import('../src/lib/server/live/resources.ts')
  ).linkPull(chat, { repo: 'orchard/maps', number: 7, kind: 'checkout', sha: parent });
  const commit = (from: string, to: string) => {
    sha = to;
    const step = recordStart({
      chat,
      set: 'work',
      path: session.folder,
      kind: 'commit',
      before: null,
      after: null,
      bytes: 0
    });
    recordDone(step.id, true, { commit: { sha, branch: ref, parent: from } });
    return step.id;
  };
  const id = commit(parent, 'a'.repeat(40));
  const update = (number = 7) => publish(turn, '', 'create', number);
  return { turn, update, receipts, prompts, commit, id, mem, chat };
}

test('planning replaces only the local queue and cannot grant publication or merge', async () => {
  const { turn, chat, mem } = await fixture();
  const key = 'pull-plan:' + chat;
  const items = [{ title: 'Map labels', state: 'building' as const }];
  await planPulls(turn, items);
  assert.deepEqual(await mem.getSetting(key), items);
  await planPulls(turn, [...items, ...items]);
  assert.deepEqual(await mem.getSetting(key), items);
  await planPulls(turn, []);
  assert.deepEqual(await mem.getSetting(key), []);
  assert.equal(await load(chat), null);
  assert.equal(calls.length, 0);
});

async function review(allow: boolean, change?: () => void) {
  for (let n = 0; n < 150 && !permitAsks().length; n++) await new Promise((r) => setTimeout(r, 20));
  const card = permitAsks()[0];
  assert.equal(card?.local?.preview, 'update-pr');
  assert.ok(card.fields.some((f) => f.value === '@mapmaker'));
  assert.ok(!card.local?.credential);
  change?.();
  assert.ok(answerPermit(card.id, card.code, allow));
}

async function managedReview(ref: string) {
  const f = await fixture(ref);
  delete f.turn.write!.directPush;
  f.turn.questionSource = { line: 'orchard-request' };
  f.turn.write!.typed = 'Open a PR';
  const open = () => publish({ ...f.turn }, 'Map labels', 'create');
  const initial = await open();
  assert.equal(initial.actionOutcome, 'changed', initial.notes.join(' '));
  assert.deepEqual(calls, ['push ' + sha + ' ' + ref, 'open']);
  calls.length = 0;
  return { ...f, open, first: sha };
}

test('managed review updates stop at the published commit, keep the PR and lease every push', async () => {
  for (const ref of [branch, 'feat/orchard']) {
    const { chat, open, commit, first } = await managedReview(ref);
    const fix = commit(first, 'c'.repeat(40));
    const tests = commit(sha, 'd'.repeat(40));
    const result = await open();
    assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
    assert.deepEqual(leases, [absent, first]);
    assert.deepEqual(calls, ['push ' + sha + ' ' + ref]);
    assert.equal((await load(chat))?.sha, sha);
    for (const id of [fix, tests]) assert.ok(steps().find((s) => s.id === id)?.published);
  }
});

test('a changed or deleted managed review cannot be treated as a fresh branch', async () => {
  const { chat, open, commit, first } = await managedReview(branch);
  const fix = commit(first, 'c'.repeat(40));
  for (const drift of [
    { headRefOid: 'f'.repeat(40) },
    { headRefName: 'other' },
    { baseRefName: 'other' },
    { number: 43 },
    { isCrossRepository: true },
    { state: 'CLOSED' }
  ]) {
    reviewed = drift;
    assert.match((await open()).notes.join(' '), /changed/);
  }
  reviewed = {};
  login = '8';
  assert.match((await open()).notes.join(' '), /changed/);
  login = '7';
  assert.deepEqual(leases, [absent]);
  beforePush = () => {
    managed = absent;
  };
  assert.match((await open()).notes.join(' '), /confirm the push/);
  assert.deepEqual(leases, [absent, first]);
  assert.deepEqual(calls, []);
  assert.equal((await load(chat))?.sha, first);
  assert.ok(!steps().find((s) => s.id === fix)?.published);
});

async function waitingReview() {
  const f = await fixture();
  delete f.turn.write!.directPush;
  f.turn.questionSource = { line: 'orchard-request' };
  f.turn.write!.typed = 'Open a PR and merge when green';
  const publishAgain = () => publish(f.turn, 'Map labels', 'merge');
  assert.equal((await publishAgain()).actionOutcome, 'changed');
  const job = (await load(f.chat))!;
  assert.ok(job.auto && job.merge && job.request);
  calls.length = 0;
  return { ...f, job, publishAgain };
}

for (const errors of [0, 1]) {
  test(`PR status reports ${errors ? 'a read retry' : 'merge progress'} during a polling delay`, async () => {
    const { pullStatus } = await import('../src/lib/server/live/pull-request.ts');
    const { visiblePulls } = await import('../src/lib/server/live/pull-watch.ts');
    const { pullProgress } = await import('../src/lib/chats/pull-status.ts');
    const { chat, job } = await waitingReview();
    await save(chat, { ...job, errors, retryAt: Date.now() + 60_000 });
    const expected = errors ? 'Could not read status. Retrying shortly.' : 'Merge when green.';
    assert.equal(pullProgress((await visiblePulls())[chat]), expected);
    const status = (await pullStatus(chat)).notes[0];
    assert.ok(status.endsWith(expected), status);
    assert.ok(await stopWatch(chat, job.number, job.sha, job.state));
  });
}

async function publicationCard() {
  for (let i = 0; i < 100 && !permitAsks().length; i++) await new Promise((r) => setTimeout(r, 10));
  const card = permitAsks()[0];
  assert.ok(card?.local?.pullRequest);
  return card;
}

async function replacementCard() {
  const card = await publicationCard();
  assert.equal(card?.local?.pullRequest?.suggested, 'checks');
  assert.ok(card.fields.some((f) => f.value.includes('replaces the watch on PR #42')));
  assert.ok(card.fields.some((f) => f.value.includes('Earlier merge permission ends')));
  return card;
}

test('a worker cannot publish or replace a suspended watch with another PR', async () => {
  const { turn, job, chat, update } = await waitingReview();
  const suspended = { ...job, state: 'failed' as const, merge: false, suspendedSha: job.sha };
  await save(chat, suspended);
  assert.match((await update(8)).notes[0], /another chat/);
  assert.match(
    (
      await publish(
        { ...turn, teamWorker: {} as NonNullable<LiveTurn['teamWorker']> },
        'Map labels',
        'merge'
      )
    ).notes[0],
    /parent chat/
  );
  assert.deepEqual(await load(chat), suspended);
  assert.deepEqual(calls, []);
  assert.ok(await stopWatch(chat, 42, job.sha, 'failed'));
});

test('a new revision replaces only the waiting watch and requires a fresh merge choice even in Auto', async () => {
  const { job, chat, commit, publishAgain } = await waitingReview();
  assert.match((await publishAgain()).notes[0], /Already watching/);
  await save(chat, { ...job, reviewedBase: parent, failedCount: 1, threadCount: 3, errors: 2 });
  commit(job.sha, 'c'.repeat(40));
  commit(sha, 'd'.repeat(40));
  const pending = publishAgain();
  const card = await replacementCard();
  await pollPulls();
  assert.equal((await load(chat))?.failedCount, 0);
  assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'checks'));
  assert.equal((await pending).actionOutcome, 'changed');
  assert.deepEqual(calls, ['push ' + sha + ' ' + branch]);
  assert.deepEqual(leases, [absent, job.sha]);
  const fresh = (await load(chat))!;
  assert.deepEqual(fresh, {
    repairSource: { line: 'orchard-request', session: session.id, attempts: 0 },
    repo: job.repo,
    number: job.number,
    branch,
    base: job.base,
    account: job.account,
    profile: job.profile,
    step: 'checks',
    sha,
    merge: false,
    auto: false,
    state: 'waiting',
    until: fresh.until
  });
  assert.equal(await stopWatch(chat, 42, job.sha, 'waiting'), false);
  commit(sha, 'e'.repeat(40));
  const next = publishAgain();
  const approve = await replacementCard();
  assert.ok(answerPermit(approve.id, approve.code, true, undefined, undefined, 'ci'));
  assert.equal((await next).actionOutcome, 'changed');
  const authorized = (await load(chat))!;
  assert.equal(authorized.sha, sha);
  assert.ok(authorized.merge && !authorized.auto && authorized.step === 'ci');
  assert.ok(await stopWatch(chat, 42, sha, 'waiting'));
});

test('a manual publication uses up the Auto request even when the user chooses no watch', async () => {
  const { turn, chat, commit } = await fixture();
  delete turn.write!.directPush;
  turn.write!.typed = 'Open a PR and merge when green';
  const first = publish(turn, 'Map labels', 'checks');
  const card = await publicationCard();
  assert.equal(card?.local?.pullRequest?.suggested, 'checks');
  assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'create'));
  assert.equal((await first).actionOutcome, 'changed');
  const original = await load(chat);
  assert.equal(original?.state, 'created');
  calls.length = 0;
  commit(sha, 'c'.repeat(40));
  const second = publish(turn, 'Map labels', 'merge');
  const next = await publicationCard();
  assert.ok(answerPermit(next.id, next.code, false));
  assert.match((await second).notes[0], /declined/);
  assert.deepEqual(await load(chat), original);
  assert.deepEqual(calls, []);
});

test('stopping the watch does not let the same Auto turn authorize another merge', async () => {
  const { job, chat, commit, publishAgain } = await waitingReview();
  assert.ok(await stopWatch(chat, job.number, job.sha, 'waiting'));
  commit(job.sha, 'c'.repeat(40));
  const pending = publishAgain();
  const card = await publicationCard();
  assert.ok(answerPermit(card.id, card.code, false));
  assert.match((await pending).notes[0], /declined/);
  assert.deepEqual(calls, []);
});

test('a native update reviews the range from the watched commit and can stop at publication', async () => {
  const { job, chat, turn, publishAgain } = await waitingReview();
  turn.native = { folder: session.folder, current: () => true } as NonNullable<LiveTurn['native']>;
  sha = 'd'.repeat(40);
  const pending = publishAgain();
  const card = await replacementCard();
  assert.ok(card.fields.some((field) => field.name === 'Base' && field.value === job.sha));
  assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'create'));
  assert.equal((await pending).actionOutcome, 'changed');
  assert.deepEqual(leases, [absent, job.sha]);
  const fresh = (await load(chat))!;
  assert.equal(fresh.state, 'created');
  assert.equal(fresh.sha, sha);
  assert.equal(fresh.merge, false);
});

test('a failed watch can resume from a verified intermediate GitHub revision after fresh review', async () => {
  for (const move of [false, true]) {
    const { job, chat, turn, publishAgain } = await waitingReview();
    const failed = { ...job, state: 'failed' as const };
    await save(chat, failed);
    turn.native = { folder: session.folder, current: () => true } as NonNullable<
      LiveTurn['native']
    >;
    managed = 'c'.repeat(40);
    sha = 'd'.repeat(40);
    if (!move) {
      await pollPulls();
      assert.equal((await load(chat))?.state, 'changed');
    }
    const pending = publishAgain();
    const card = await publicationCard();
    assert.ok(card.fields.some((field) => field.name === 'Base' && field.value === managed));
    assert.equal(card.local?.pullRequest?.suggested, 'checks');
    if (move) managed = 'e'.repeat(40);
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'checks'));
    const result = await pending;
    if (move) {
      assert.deepEqual(leases, [absent]);
      assert.deepEqual(await load(chat), failed);
      assert.match(result.notes[0], /head changed/);
    } else {
      assert.equal(result.actionOutcome, 'changed');
      assert.deepEqual(leases, [absent, 'c'.repeat(40)]);
      assert.equal((await load(chat))?.sha, sha);
      assert.equal((await load(chat))?.merge, false);
    }
  }
});

test('a failed watch rejects unrelated history on either side of the remote head', async () => {
  const { job, chat, turn, publishAgain } = await waitingReview();
  await save(chat, { ...job, state: 'failed' });
  turn.native = { folder: session.folder, current: () => true } as NonNullable<LiveTurn['native']>;
  managed = 'c'.repeat(40);
  sha = 'd'.repeat(40);
  try {
    unrelated = job.sha;
    assert.match((await publishAgain()).notes[0], /PR head changed/);
    unrelated = sha;
    assert.match((await publishAgain()).notes[0], /No new commits verified/);
    assert.deepEqual(leases, [absent]);
    assert.equal((await load(chat))?.sha, job.sha);
  } finally {
    unrelated = undefined;
  }
});

test('a replacement cannot take over another branch, checkout, merge, CI or unrelated history', async () => {
  const { job, chat, update, commit, publishAgain } = await waitingReview();
  commit(job.sha, 'c'.repeat(40));
  assert.match((await update()).notes[0], /Already watching/);
  for (const change of [
    { branch: 'feat/other' },
    { mergeSha: parent },
    { state: 'confirming' },
    { state: 'uncertain' },
    { state: 'monitoring' },
    { state: 'awaitingDraft' },
    { repo: 'orchard/other' },
    { profile: 'other' }
  ] as const) {
    const other = { ...job, ...change };
    await save(chat, other);
    assert.match(
      (await publishAgain()).notes[0],
      /Already watching|Verify the previous merge|changed/
    );
    assert.deepEqual(await load(chat), other);
  }
  await save(chat, job);
  commit(parent, 'd'.repeat(40));
  assert.match((await publishAgain()).notes[0], /changed/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await load(chat), job);
  assert.ok(await stopWatch(chat, 42, job.sha, 'waiting'));
});

test('decline, remote drift and a rejected push preserve the watch. Stop works while deciding', async () => {
  const { job, chat, commit, publishAgain } = await waitingReview();
  const fix = commit(job.sha, 'c'.repeat(40));
  for (const scenario of ['decline', 'head', 'base', 'closed', 'account', 'rejected', 'stop']) {
    const pending = publishAgain();
    const card = await replacementCard();
    if (scenario === 'head') reviewed = { headRefOid: parent };
    if (scenario === 'base') reviewed = { baseRefName: 'other' };
    if (scenario === 'closed') reviewed = { state: 'CLOSED' };
    if (scenario === 'account') login = 'other';
    if (scenario === 'rejected')
      beforePush = () => {
        throw Error('Rejected');
      };
    if (scenario === 'stop') assert.ok(await stopWatch(chat, job.number, job.sha, 'waiting'));
    assert.ok(
      scenario === 'decline'
        ? answerPermit(card.id, card.code, false)
        : answerPermit(card.id, card.code, true, undefined, undefined, 'checks')
    );
    assert.equal((await pending).actionOutcome, undefined, scenario);
    assert.deepEqual(calls, []);
    assert.deepEqual(
      await load(chat),
      scenario === 'stop' ? { ...job, state: 'stopped', merge: false } : job
    );
    assert.ok(!steps().find((s) => s.id === fix)?.published);
    reviewed = {};
    login = '7';
    managed = job.sha;
    beforePush = undefined;
  }
  assert.deepEqual(leases, [absent]);
});

test('an ambiguous push is reconciled once and only the verified new revision can be watched', async () => {
  for (const scenario of ['accepted', 'lease lost', 'unavailable', 'retargeted']) {
    const { job, chat, commit, publishAgain } = await waitingReview();
    const fix = commit(job.sha, 'c'.repeat(40));
    losePushReply = true;
    beforePush = () => {
      if (scenario === 'lease lost') managed = parent;
      if (scenario === 'unavailable') unavailableTip = true;
      if (scenario === 'retargeted') reviewed = { baseRefName: 'other' };
    };
    const pending = publishAgain();
    const card = await replacementCard();
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'checks'));
    const result = await pending;
    const current = (await load(chat))!;
    assert.deepEqual(leases, [absent, job.sha]);
    assert.deepEqual(calls, scenario === 'lease lost' ? [] : ['push ' + sha + ' ' + branch]);
    assert.equal(current.merge, false);
    assert.equal(current.request, undefined);
    assert.equal(
      !!steps().find((s) => s.id === fix)?.published,
      scenario === 'accepted' || scenario === 'retargeted'
    );
    if (scenario === 'accepted') {
      assert.equal(result.actionOutcome, 'changed');
      assert.equal(current.sha, sha);
      assert.equal(current.state, 'waiting');
      assert.ok(await stopWatch(chat, job.number, sha, 'waiting'));
    } else {
      assert.equal(result.actionOutcome, undefined);
      assert.equal(current.state, 'changed');
      assert.equal(current.sha, job.sha);
    }
  }
});

test('a late green poll cannot claim a replaced watch for merge', async () => {
  const { job, chat, commit, turn } = await waitingReview();
  commit(job.sha, 'c'.repeat(40));
  reviewed = { mergeStateStatus: 'CLEAN', statusCheckRollup: [{ conclusion: 'SUCCESS' }] };
  const read = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  afterRead = async () => {
    afterRead = undefined;
    read.resolve();
    await resume.promise;
  };
  const poll = pollPulls();
  try {
    await read.promise;
    const pending = publish({ ...turn }, 'Updated map', 'merge');
    const card = await replacementCard();
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'checks'));
    assert.equal((await pending).actionOutcome, 'changed');
  } finally {
    resume.resolve();
    await poll;
  }
  assert.equal((await load(chat))?.sha, sha);
  assert.equal((await load(chat))?.state, 'waiting');
  await pollPulls();
  assert.equal((await load(chat))?.state, 'green');
  assert.deepEqual(calls, ['push ' + sha + ' ' + branch]);
});

test('a confirmed push followed by a verification failure retires the old merge grant', async () => {
  for (const scenario of ['remote', 'session', 'account', 'concurrent change']) {
    const { job, chat, commit, publishAgain } = await waitingReview();
    const fix = commit(job.sha, 'c'.repeat(40));
    beforePush = async () => {
      if (scenario === 'remote') reviewed = { headRefOid: job.sha };
      if (scenario === 'session') session = { ...session, id: 'ended' };
      if (scenario === 'account') login = 'other';
      if (scenario === 'concurrent change') await save(chat, { ...job, state: 'stopped' });
    };
    const pending = publishAgain();
    const card = await replacementCard();
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'merge'));
    assert.match((await pending).notes[0], /Branch pushed/);
    assert.ok(steps().find((s) => s.id === fix)?.published);
    assert.deepEqual(calls, ['push ' + sha + ' ' + branch]);
    const old = (await load(chat))!;
    if (scenario === 'concurrent change') assert.deepEqual(old, { ...job, state: 'stopped' });
    else {
      assert.equal(old.state, 'changed');
      assert.equal(old.merge, false);
      assert.equal(old.request, undefined);
    }
  }
});

test('a requested review can still expose failing checks for that exact revision', async () => {
  const { chat } = await managedReview(branch);
  const { reviewFeedback, selectedFeedback } =
    await import('../src/lib/server/live/review-feedback.ts');
  const job = (await load(chat))!;
  reviewed = {
    reviewDecision: 'CHANGES_REQUESTED',
    statusCheckRollup: [{ conclusion: 'FAILURE' }, { state: 'ERROR' }, { conclusion: 'SUCCESS' }]
  };
  await save(chat, { ...job, state: 'waiting', step: 'checks' });
  await pollPulls();
  assert.equal((await load(chat))?.state, 'review');
  assert.equal((await load(chat))?.failedCount, 2);
  const request = { number: job.number, sha, kind: 'checks' };
  const feedback = await reviewFeedback(chat, request);
  assert.equal(feedback.rows[0]?.body, 'Map test failed');
  const selection = { ...request, ids: [feedback.rows[0].id] };
  assert.match((await selectedFeedback(chat, selection)).body, /Map test failed/);
  session = { ...session, id: 'another-session' };
  await assert.rejects(selectedFeedback(chat, selection));
  reviewed.number = 43;
  await assert.rejects(reviewFeedback(chat, request));
  reviewed = { statusCheckRollup: [{ conclusion: 'SUCCESS' }] };
  await assert.rejects(reviewFeedback(chat, request));
});

test('Auto uses the linked branch and CLI without a token card, logs once and can push a subsequent commit', async () => {
  const { update, receipts, commit, turn, id, mem, chat } = await fixture();
  assert.match((await update(8)).notes[0], /did not check out/);
  const r = await update();
  assert.equal(r.actionOutcome, 'changed', r.notes.join(' '));
  assert.deepEqual(calls, ['push ' + sha + ' fix/paths']);
  assert.match(receipts[0], /^Auto approved/);
  assert.match(receipts[1], /^Pushed/);
  assert.ok(steps().find((s) => s.id === id)?.published);
  const log = await mem.db.query(
    "select scope from approval_history where chat_id=$1 and category='update-pr' and decision='allowed'",
    [chat]
  );
  assert.deepEqual(log.rows, [{ scope: 'request' }]);
  commit(sha, 'c'.repeat(40));
  assert.match((await update()).notes[0], /Already handled/);
  assert.equal((await publish({ ...turn }, '', 'create', 7)).actionOutcome, 'changed');
  assert.equal(calls.length, 2);
  assert.equal(permitAsks().length, 0);
});

test('manual review binds the commit, account and branch and a declined review stays declined', async () => {
  for (const what of ['decline', 'local', 'login', 'remote', 'approved']) {
    const { turn, update, prompts } = await fixture();
    delete turn.write!.directPush;
    const outcome = update();
    await review(what !== 'decline', () => {
      if (what === 'local') sha = 'f'.repeat(40);
      if (what === 'login') login = '8';
      if (what === 'remote') remote = 'f'.repeat(40);
    });
    const result = await outcome;
    assert.equal(calls.length, what === 'approved' ? 1 : 0, what);
    if (what === 'approved') assert.equal(result.actionOutcome, 'changed');
    if (what === 'decline') assert.match((await update()).notes[0], /Already handled/);
    if (what === 'login' || what === 'remote') assert.equal(prompts.length, 1);
  }
});

test('a changed PR offers review, separate publication or local work, never a forced retry', async () => {
  for (const choice of [
    'Review the latest changes',
    'Keep changes local',
    'Open a separate PR',
    'Tell me more',
    null
  ]) {
    const { turn, update } = await fixture();
    remote = 'd'.repeat(40);
    turn.ask = async ([q]) => {
      assert.deepEqual(
        q.choices.map((c) => c.label),
        ['Review the latest changes', 'Open a separate PR', 'Keep changes local']
      );
      return choice ? [[choice]] : null;
    };
    const task = update();
    if (choice === 'Open a separate PR') await review(true);
    const outcome = await task;
    if (choice === 'Review the latest changes') assert.match(outcome.notes[0], /git diff/);
    if (choice === 'Tell me more') assert.equal(outcome.lines[0]?.text, choice);
    if (choice === 'Open a separate PR')
      assert.deepEqual(calls, [
        'push ' + sha + ' ' + branch + '-followup-' + sha.slice(0, 10),
        'open'
      ]);
    else assert.deepEqual(calls, []);
    assert.equal(remote, 'd'.repeat(40));
  }
  const { update, prompts } = await fixture();
  beforePush = () => {
    remote = 'e'.repeat(40);
  };
  await update();
  assert.match(prompts[0], /did not confirm/);
  assert.deepEqual(calls, []);
});

test('status and a direct Auto push stay with the linked PR even if the agent suggests opening a new one', async () => {
  const { turn, chat } = await fixture();
  const { pullStatus } = await import('../src/lib/server/live/pull-request.ts');
  assert.match((await pullStatus(chat)).notes[0], /Checked out in this chat: PR #7/);
  const result = await publish(turn, 'Follow-up', 'create');
  assert.equal(result.actionOutcome, 'changed');
  assert.deepEqual(calls, ['push ' + sha + ' fix/paths']);
});

test('native commits on an ordinary branch need review of the current Git range', async () => {
  const { turn } = await fixture();
  turn.native = { folder: session.folder, current: () => true } as NonNullable<LiveTurn['native']>;
  session.worktree!.branch = 'fix/orchard';
  sha = 'd'.repeat(40);
  turn.write!.typed = 'Open a PR';
  delete turn.write!.directPush;
  const publishNative = async (change = false, expectedBase = parent) => {
    const pending = publish(turn, 'Update maps', 'create');
    for (let n = 0; n < 100 && !permitAsks().length; n++)
      await new Promise((r) => setTimeout(r, 20));
    const card = permitAsks()[0];
    assert.ok(card.local?.pullRequest);
    for (const value of ['fix/orchard', sha, expectedBase, '2', '"map.md"'])
      assert.ok(card.fields.some((f) => f.value === value));
    if (change) sha = 'e'.repeat(40);
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'create'));
    return pending;
  };
  assert.match((await publishNative(true)).notes.join(' '), /changed/);
  assert.deepEqual(calls, []);
  assert.equal((await publishNative()).actionOutcome, 'changed');
  assert.deepEqual(calls, ['push ' + sha + ' fix/orchard', 'open']);
  const first = sha;
  sha = 'f'.repeat(40);
  assert.equal((await publishNative(false, first)).actionOutcome, 'changed');
  assert.deepEqual(leases, [absent, first]);
  assert.deepEqual(calls, [
    'push ' + first + ' fix/orchard',
    'open',
    'push ' + sha + ' fix/orchard'
  ]);
});

test('an Auto continuation keeps the original PR, scope and deadline only for the same request', async () => {
  const f = await managedReview(branch);
  const job = (await load(f.chat))!;
  f.turn.write!.typed = '';
  f.commit(f.first, 'c'.repeat(40));
  assert.equal((await f.open()).actionOutcome, 'changed');
  assert.equal((await load(f.chat))?.until, job.until);
  assert.deepEqual(leases, [absent, f.first]);
  f.turn.questionSource = { line: 'another-request' };
  f.commit(sha, 'd'.repeat(40));
  const pending = f.open();
  for (let i = 0; i < 100 && !permitAsks().length; i++) await new Promise((r) => setTimeout(r, 10));
  const card = permitAsks()[0];
  assert.ok(card?.local?.pullRequest);
  answerPermit(card.id, card.code, false);
  assert.ok((await pending).notes.join(' ').includes('declined'));
  assert.equal((await load(f.chat))?.request, undefined);
  assert.equal(leases.length, 2);
});

test('Team parent repairs keep their run across a reviewed correction and respect busy and cancelled chats', async (t) => {
  const { turn, chat, commit } = await fixture();
  delete turn.write!.directPush;
  const line = 'orchard-request';
  const teamRun = 'orchard-run';
  turn.questionSource = { line };
  turn.teamRun = teamRun;
  turn.write!.typed = 'Open a PR and merge when green';
  let busy = false;
  let cancelled = false;
  const wakes: unknown[] = [];
  const chats = await import('../src/lib/server/chats.ts');
  t.mock.module('../src/lib/server/chats.ts', {
    namedExports: {
      ...chats,
      chatOccupied: () => busy,
      getChat: async () => ({
        chat: {},
        messages: [
          { id: line, role: 'you', trail: { teamRun } },
          { id: 'answer', role: 'uuli', trail: { stopped: cancelled } }
        ]
      }),
      continueTurn: async (...args: unknown[]) => {
        if (!(await (args[4] as () => Promise<boolean>)())) return false;
        wakes.push(args[3]);
        return true;
      }
    }
  });
  const approve = async () => {
    const pending = publish(turn, 'Map labels', 'merge');
    const card = await publicationCard();
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, 'merge'));
    assert.equal((await pending).actionOutcome, 'changed');
  };
  await approve();
  reviewed = { statusCheckRollup: [{ conclusion: 'FAILURE' }] };
  await pollPulls();
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'sent');
  turn.teamRun = undefined;
  turn.write!.typed = '';
  commit(sha, 'c'.repeat(40));
  await approve();
  assert.deepEqual((await load(chat))?.repairSource, {
    line,
    session: session.id,
    attempts: 1,
    parentRun: teamRun
  });
  await pollPulls();
  const pending = (await load(chat))!;
  assert.equal(pending.repair, 'pending');
  await pollPulls();
  const sent = (await load(chat))!;
  assert.equal(sent.repairSource?.attempts, 2);
  assert.equal(wakes.length, 2);
  for (const wake of wakes) assert.equal((wake as { parentRun: string }).parentRun, teamRun);
  reviewed = {
    isDraft: false,
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }]
  };
  cancelled = true;
  await pollPulls();
  await pollPulls();
  assert.equal((await load(chat))?.state, 'review');
  cancelled = false;
  busy = true;
  await save(chat, pending);
  await pollPulls();
  assert.equal((await load(chat))?.state, 'confirming');
  await pollPulls();
  assert.equal((await load(chat))?.state, 'waiting');
  await save(chat, sent);
  await pollPulls();
  await pollPulls();
  assert.equal((await load(chat))?.state, 'waiting');
  assert.ok(!calls.includes('merge'));
  busy = false;
  await pollPulls();
  await pollPulls();
  assert.equal((await load(chat))?.state, 'merged');
  assert.equal(calls.filter((x) => x === 'merge').length, 1);
  reviewed = {};
});

test('failed checks wake only the originating idle chat once with vetted log context', async (t) => {
  const { chat } = await managedReview(branch);
  const job = (await load(chat))!;
  let busy = true;
  let line = 'orchard-request';
  let followup = '';
  let interrupt = false;
  let crashAfterAcceptance = false;
  let beforeAcceptance: typeof job | undefined;
  const wakes: unknown[][] = [];
  const chats = await import('../src/lib/server/chats.ts');
  t.mock.module('../src/lib/server/chats.ts', {
    namedExports: {
      ...chats,
      chatOccupied: () => busy,
      getChat: async () => ({
        chat: {},
        messages: [
          { role: 'you', id: line },
          { role: 'uuli', id: 'reply' },
          ...(followup
            ? [
                { role: 'you', id: 'later', text: followup },
                { role: 'uuli', id: 'later-answer' }
              ]
            : [])
        ]
      }),
      continueTurn: async (...args: unknown[]) => {
        if (interrupt) {
          beforeAcceptance = (await load(chat)) ?? undefined;
          interrupt = false;
          busy = true;
          return false;
        }
        if (!(await (args[4] as () => Promise<boolean>)())) return false;
        wakes.push(args);
        if (crashAfterAcceptance) throw new Error('lost dispatch acknowledgement');
        return true;
      }
    }
  });
  reviewed = { statusCheckRollup: [{ conclusion: 'FAILURE' }] };
  const watch = async (attempts = 0) => {
    await save(chat, {
      ...job,
      merge: true,
      state: 'waiting',
      step: 'merge',
      repairSource: { line: 'orchard-request', session: session.id, attempts }
    });
    await pollPulls();
  };
  await watch();
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'pending');
  assert.equal((await load(chat))?.merge, false);
  busy = false;
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'sent');
  assert.equal(JSON.stringify(await load(chat)).includes('Map test failed'), false);
  assert.match(String(wakes[0]?.[2]), /Checks failed on PR #42/);
  assert.equal((await chats.getChat(chat))?.messages.length, 0);
  assert.deepEqual(wakes[0]?.[3], {
    line,
    session: session.id,
    profile: job.profile,
    body: 'Map test failed'
  });
  await pollPulls();
  await watch(3);
  await pollPulls();
  const messages = (await chats.getChat(chat))?.messages;
  assert.deepEqual(
    messages?.map((m) => [m.role, m.text]),
    [['uuli', 'Checks failed on PR #42. I reached the automatic retry limit.']]
  );
  assert.equal((await load(chat))?.repair, 'blocked');
  await watch();
  interrupt = true;
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'pending');
  assert.equal((await load(chat))?.repairSource?.attempts, 0);
  // Restore the durable state taken inside continueTurn, before it returned.
  assert.equal(beforeAcceptance?.repair, 'pending');
  await save(chat, beforeAcceptance!);
  busy = false;
  followup = 'I don’t know if I missed it. Can one teammate have multiple assignments?';
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'sent');
  assert.equal(wakes[1]?.[1], 'later-answer');
  assert.deepEqual(wakes[1]?.[3], wakes[0]?.[3]);
  assert.equal((await load(chat))?.accepting, undefined);
  await watch();
  crashAfterAcceptance = true;
  await pollPulls();
  assert.ok((await load(chat))?.accepting);
  crashAfterAcceptance = false;
  await pollPulls();
  await pollPulls();
  assert.equal((await load(chat))?.accepting, undefined);
  assert.equal((await load(chat))?.repair, 'sent');
  assert.equal(wakes.length, 3);
  assert.equal(
    (await chats.getChat(chat))?.messages.filter((m) => m.text.includes('before resuming')).length,
    1
  );
  await watch();
  followup = 'Please stop working on this PR.';
  await pollPulls();
  assert.equal((await load(chat))?.repairReason, 'cancelled');
  followup = '';
  await watch();
  line = 'newer';
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'blocked');
  line = 'orchard-request';
  const sessions = await import('../src/lib/server/live/session.ts');
  t.mock.module('../src/lib/server/live/session.ts', {
    namedExports: { ...sessions, sessionOf: (id: string) => (id === chat ? session : undefined) }
  });
  for (const state of ['review', 'ciFailed', 'merged', 'ciPassed', 'draftReady'] as const) {
    const count: number = wakes.length;
    await save(chat, {
      ...job,
      merge: false,
      state,
      notice: { state, status: 'pending', attempts: 0 },
      repairSource: { line, session: session.id, attempts: 0 }
    });
    interrupt = true;
    await pollPulls();
    const snapshot: typeof job | undefined = beforeAcceptance;
    assert.ok(snapshot);
    assert.deepEqual(snapshot.notice, { state, status: 'pending', attempts: 0 });
    assert.equal(snapshot.accepting, undefined);
    assert.equal(wakes.length, count);
    await save(chat, snapshot);
    busy = false;
    crashAfterAcceptance = true;
    await pollPulls();
    assert.ok((await load(chat))?.accepting);
    assert.equal(wakes.length, count + 1);
    if (state === 'merged' || state === 'ciPassed' || state === 'draftReady') {
      const wake = wakes[count]!;
      assert.match(String(wake[2]), /Do not use tools/);
      assert.match(
        String(wake[2]),
        state === 'merged'
          ? /request merged/
          : state === 'ciPassed'
            ? /CI passed/
            : /installer draft/
      );
      const body = JSON.parse((wake[3] as { body: string }).body);
      assert.equal(body.base, job.base);
      assert.equal(body.state, state);
    }
    crashAfterAcceptance = false;
    await pollPulls();
    assert.equal((await load(chat))?.notice?.status, 'sent');
    assert.equal((await load(chat))?.accepting, undefined);
    await pollPulls();
    assert.equal(wakes.length, count + 1);
  }
  await watch();
  session = { ...session, id: 'changed' };
  await pollPulls();
  assert.equal((await load(chat))?.repair, 'blocked');
  assert.equal(wakes.length, 8);
  reviewed = {};
});

test('only completed watches yield to another PR and keep the final status on its link', async () => {
  const { pullLabels } = await import('#lib/chats/pull-status.ts');
  const { linkPull } = await import('#lib/server/live/resources.ts');
  for (const state of Object.keys(pullLabels) as (keyof typeof pullLabels)[]) {
    const settled = [
      'merged',
      'closed',
      'ciPassed',
      'ciSkipped',
      'ciStopped',
      'draftReady',
      'noCI'
    ].includes(state);
    for (const updating of [true, false]) {
      const { chat, turn, mem, update } = await fixture();
      const repo = 'orchard/maps';
      const old = {
        repo,
        number: 652,
        sha: parent,
        branch: 'uuli/old',
        base: 'main',
        state,
        merge: false,
        until: Date.now() + 60000,
        account: '7',
        profile: idOf(turn.agent),
        auto: true
      };
      await linkPull(chat, {
        repo,
        number: 652,
        sha: parent,
        kind: 'published',
        state: 'waiting'
      });
      await save(chat, old);
      delete turn.write!.directPush;
      turn.questionSource = { line: 'new-request' };
      turn.write!.typed = 'Open a PR';
      if (updating) turn.write!.directPush = 'Push my changes to PR #7';
      const result = await (updating ? update() : publish(turn, 'Map labels', 'create'));
      assert.equal(
        result.actionOutcome === 'changed',
        settled,
        state + ' ' + result.notes.join(' ')
      );
      assert.equal(calls.length, settled ? (updating ? 1 : 2) : 0);
      assert.equal((await load(chat))?.number, settled ? (updating ? undefined : 42) : 652);
      if (settled) {
        const links = await mem.getSetting<Record<string, { state: string }>>(
          'linked-pulls:' + chat
        );
        assert.equal(links?.[repo + '#652'].state, state);
      }
    }
  }
});
