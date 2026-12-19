import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import type { Session } from '../src/lib/server/live/session.ts';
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
mock.module('../src/lib/server/live/mac-command.ts', {
  namedExports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/mode.ts', {
  namedExports: { ...mode, effectiveSession: async () => session }
});
mock.module('../src/lib/server/live/worktree.ts', {
  namedExports: {
    ...trees,
    linked: () => true,
    pristine: async () => true,
    checkoutFetched: async () => true
  }
});
mock.module('../src/lib/server/live/commit.ts', {
  namedExports: { ...git, checkout: async () => ({ branch, parent: sha }) }
});
mock.module('../src/lib/server/live/github.ts', {
  namedExports: {
    origin: async () => 'orchard/maps',
    fetchPull: async () => sha,
    account: async () => '7',
    destination: async () => 'main',
    compareBase: async (_repo: string, _base: string, base: string) => base === parent,
    push: async (_common: string, _repo: string, head: string, ref: string) =>
      calls.push('push ' + head + ' ' + ref),
    openPull: async () => {
      calls.push('open');
      return 42;
    }
  }
});
const { createChat } = await import('../src/lib/server/chats.ts');
const { publish } = await import('../src/lib/server/live/pull-request.ts');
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
  assert.ok(
    await (await import('../src/lib/server/live/preview-approval.ts')).previewAllowed(turn)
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
  assert.deepEqual(calls, ['push ' + sha + ' ' + branch, 'open']);
  assert.ok(steps().find((s) => s.id === step.id)?.published);
  assert.equal((await load(chat))?.merge, true);
  assert.match((await call()).notes.join(' '), /Already watching/);
  assert.equal(calls.length, 2);
});
