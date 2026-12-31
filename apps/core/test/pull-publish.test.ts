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
let beforePush: (() => void) | undefined;
const absent = '0'.repeat(40);
let managed = absent;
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
    nativeRange: async (_folder: string, _head: string, base = parent) => ({
      base,
      count: '2',
      paths: '"map.md"'
    })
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
    viewPull: async () => ({
      number: 42,
      state: 'OPEN',
      isCrossRepository: false,
      headRefName: session.worktree?.branch,
      headRefOid: managed,
      baseRefName: 'main',
      statusCheckRollup: [],
      ...reviewed
    }),
    forgeOutput: async (_tool: string, args: string[]) => {
      if (args[0] === 'api' && args[1].endsWith('/check-runs?per_page=100'))
        return JSON.stringify([{ id: 3, head_sha: sha, conclusion: 'failure' }]);
      if (args[0] === 'run' && args.includes('--log-failed')) return 'Map test failed';
      throw Error('Unexpected request');
    },
    compareBase: async (_repo: string, _base: string, base: string) => base === parent,
    push: async (_common: string, _repo: string, head: string, ref: string, expected?: string) => {
      beforePush?.();
      if (expected && ref === 'fix/paths') {
        if (expected !== remote) throw new Error('changed');
        remote = head;
      } else {
        leases.push(expected);
        if (expected !== managed) throw Error('Branch moved');
        managed = head;
      }
      calls.push('push ' + head + ' ' + ref);
    },
    openPull: async () => {
      calls.push('open');
      return 42;
    }
  }
});
const { createChat } = await import('../src/lib/server/chats.ts');
const { publish, directUpdate } = await import('../src/lib/server/live/pull-request.ts');
const { load, stopWatch } = await import('../src/lib/server/live/pull-watch.ts');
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
  assert.match((await call()).notes.join(' '), /PR #42/);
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

test('a requested review can still expose failing checks for that exact revision', async () => {
  const { chat } = await managedReview(branch);
  const { reviewFeedback, selectedFeedback } =
    await import('../src/lib/server/live/review-feedback.ts');
  const { pollPulls, save } = await import('../src/lib/server/live/pull-watch.ts');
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
