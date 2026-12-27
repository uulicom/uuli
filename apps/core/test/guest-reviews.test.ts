// The actual approval, journal, egress ledger and watch, with a fictional forge.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import type { Session } from '../src/lib/server/live/session.ts';
import { kindOf } from '../src/lib/chats/forge.ts';

useThrowawayHome('guest-reviews');
let cli = true;
let desktop = true;
let helper = true;
let repo = '';
let current: Session;
const branch = 'uuli/garden-23';
const sha = '1'.repeat(40);
const parent = '2'.repeat(40);
const actions: string[] = [];
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    forgeProgram: (tool: string) => (cli || tool === 'git' ? { file: tool, prefix: [] } : undefined)
  }
});
const homes = await import('../src/lib/server/homes.ts');
mock.module('../src/lib/server/homes.ts', {
  exports: { ...homes, worktreeDesktop: () => desktop, macDesktop: () => false }
});
const box = await import('../src/lib/server/live/desktop-box.ts');
mock.module('../src/lib/server/live/desktop-box.ts', {
  exports: { ...box, desktopBoxAvailable: () => helper }
});
const git = await import('../src/lib/server/live/commit.ts');
mock.module('../src/lib/server/live/commit.ts', {
  exports: { ...git, checkout: async () => ({ branch, parent: sha }) }
});
const mode = await import('../src/lib/server/live/mode.ts');
mock.module('../src/lib/server/live/mode.ts', {
  exports: { ...mode, effectiveSession: async () => current }
});
const sessions = await import('../src/lib/server/live/session.ts');
mock.module('../src/lib/server/live/session.ts', {
  exports: { ...sessions, sessionOf: () => current }
});
const trees = await import('../src/lib/server/live/worktree.ts');
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...trees,
    linked: () => true,
    previewHead: async () => sha,
    worktreeDirty: async () => false
  }
});
mock.module('../src/lib/server/live/github.ts', { exports: { origin: async () => repo } });
mock.module('../src/lib/server/live/forges/index.ts', {
  exports: {
    forge: (r: string) => ({
      kind: kindOf(r),
      authStatus: async () => {
        actions.push('auth');
        return 'reviewer';
      },
      destination: async () => 'main',
      compareBase: async (base: string, id: string) => base === 'main' && id === parent,
      updateReview: async (_common: string, id: string, ref: string, expected: string) => {
        assert.equal(id, sha);
        assert.equal(ref, branch);
        assert.equal(expected, '0'.repeat(40));
        actions.push('push');
      },
      createReview: async () => {
        actions.push('open');
        return 3;
      },
      getChecks: async () => ({
        number: 3,
        headRefName: branch,
        headRefOid: sha,
        baseRefName: 'main',
        state: 'OPEN',
        isCrossRepository: false,
        isDraft: false,
        mergeStateStatus: 'CLEAN',
        reviewDecision: '',
        statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }]
      }),
      listReviewThreads: async () => [],
      merge: async () => {
        actions.push('merge');
        return { sha: '3'.repeat(40) };
      }
    })
  }
});
const { memory } = await import('@uuli/memory');
const { createChat } = await import('../src/lib/server/chats.ts');
const { publish } = await import('../src/lib/server/live/pull-request.ts');
const { pollPulls, load, allowed, visiblePulls, githubLedger, approveReviewedPull } =
  await import('../src/lib/server/live/pull-watch.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const { recordStart, recordDone } = await import('../src/lib/server/live/journal.ts');
const { chatChoiceKey, idOf } = await import('../src/lib/server/chat-models.ts');
async function fixture() {
  actions.length = 0;
  const mem = await memory();
  const agent = { cli: 'claude' as const };
  const profile = idOf(agent);
  await mem.setSetting('access', { agent, aiReadsText: true, liveReads: true, liveWrites: true });
  const { id: chat } = await createChat({});
  await mem.setSetting(chatChoiceKey(chat), { profile, mode: 'auto' });
  const folder = '/tmp/fictional garden';
  current = {
    id: 'garden',
    folder,
    chat,
    commandsFine: true,
    worktree: { folder, common: '/tmp/garden/.git', branch },
    preset: { mode: 'auto', profile }
  } as Session;
  const signal = AbortSignal.timeout(15_000);
  const turn = {
    agent,
    chat,
    signal,
    write: {
      chat,
      session: current,
      typed: 'Open a PR',
      macCommand: { signal, decision: () => {} }
    }
  } as unknown as LiveTurn;
  const step = recordStart({
    chat,
    set: 'work',
    path: folder,
    kind: 'commit',
    before: null,
    after: null,
    bytes: 0
  });
  recordDone(step.id, true, { commit: { sha, branch, parent } });
  return { chat, turn, open: () => publish(turn, 'Plant herbs', 'create') };
}
async function choose(yes: boolean, before?: () => void) {
  for (let i = 0; i < 100 && !permitAsks().length; i++) await new Promise((r) => setTimeout(r, 20));
  const card = permitAsks()[0];
  assert.ok(card?.local?.pullRequest);
  assert.ok(card.fields.some((f) => f.value === sha));
  before?.();
  assert.ok(
    answerPermit(card.id, card.code, yes, undefined, undefined, yes ? 'checks' : undefined)
  );
}
test('a helper alone, a missing CLI, checkout updates and revoked grants cannot publish', async () => {
  repo = 'garden/plants';
  const { open, turn } = await fixture();
  desktop = false;
  assert.match((await open()).notes[0], /isolated worktree/);
  desktop = true;
  helper = false;
  assert.match((await open()).notes[0], /isolated worktree/);
  helper = true;
  await assert.rejects(
    githubLedger(0, async () => {
      actions.push('workflow');
    })
  );
  assert.match((await publish(turn, '', 'create', 3)).notes[0], /isolated worktree/);
  cli = false;
  assert.match((await open()).notes[0], /GitHub CLI \(gh\)/);
  cli = true;
  const pending = open();
  await choose(true, () => {
    current.commandsFine = false;
  });
  assert.match((await pending).notes[0], /changed/);
  assert.equal(actions.length, 0);
});
for (const project of [
  'garden/plants',
  'gitlab.example.test/garden/plants',
  'dev.azure.com/orchard/garden/_git/plants'
]) {
  test(
    kindOf(project) + ' requires confirmation even in Auto and watches only the agreed revision',
    async () => {
      repo = project;
      const { open, chat } = await fixture();
      const declined = open();
      await choose(false);
      assert.match((await declined).notes[0], /declined/);
      assert.equal(actions.length, 0);
      const pending = open();
      await choose(true);
      const result = await pending;
      assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
      assert.deepEqual(
        actions.filter((x) => x !== 'auth'),
        ['push', 'open']
      );
      const job = (await load(chat))!;
      assert.equal(job.auto, false);
      assert.equal(job.merge, false);
      assert.equal(job.state, 'waiting');
      assert.equal(await allowed(chat, { ...job, reviewedOnGuest: undefined }), false);
      await pollPulls();
      assert.equal((await visiblePulls())[chat]?.state, 'green');
      assert.ok(!actions.includes('merge'));
      current.commandsFine = false;
      assert.equal(await approveReviewedPull(chat, job), false);
      current.commandsFine = true;
      repo = 'changed/repository';
      assert.equal(await approveReviewedPull(chat, job), false);
      repo = project;
      assert.equal(await approveReviewedPull(chat, { ...job, sha: parent }), false);
      assert.equal(await approveReviewedPull(chat, job), true);
      assert.equal((await load(chat))?.state, 'merged');
      assert.equal(await approveReviewedPull(chat, job), false);
      assert.equal(actions.filter((s) => s === 'merge').length, 1);
      const ledger = await (await memory()).egress({ limit: 8 });
      assert.ok(ledger.some((r) => r.purpose === 'live:pull_request'));
    }
  );
}
