import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, realpathSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '#lib/server/live/turn.ts';

const home = realpathSync(join(useThrowawayHome('switch-worktree', { scan: true }), 'home'));
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
let sha = '',
  verified = true;
const repo = 'orchard/maps';
mock.module('#lib/server/live/github.ts', {
  exports: {
    ...(await import('#lib/server/live/github.ts')),
    origin: async () => repo,
    fetchPull: async () => sha,
    verifiedPull: async () => verified
  }
});
const { memory } = await import('@uuli/memory');
const { createChat } = await import('#lib/server/chats.ts');
const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
const { projectKey, treeKey, isolationKey, previousTreesKey } =
  await import('#lib/server/folder-defaults.ts');
const { beginWork, switchWorktree, chatCheckouts, pristine } =
  await import('#lib/server/live/worktree.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { sessionOf, setPreset, setNativeWork, setCommitsFine, addSessionCli, stopSession } =
  await import('#lib/server/live/session.ts');
const { sessionAction } = await import('#lib/server/live/session-action.ts');
const { checkoutPull } = await import('#lib/server/live/checkout-pull.ts');
const { linkPull } = await import('#lib/server/live/resources.ts');
const { save, load } = await import('#lib/server/live/pull-watch.ts');
const { permitAsks, answerPermit } = await import('#lib/server/ai/permits.ts');
const { prepareAutoProject } = await import('#lib/server/live/mode.ts');
const { withCheckpoint, checkpointRebinder } = await import('#lib/server/live/checkpoints.ts');
const { POST, GET } = await import('../src/routes/api/chats/[id]/work/+server.ts');
const { boxRunning } = await import('#lib/server/live/guard.ts');
const options = { skip: process.platform !== 'darwin' };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8'
  }).trim();
async function fixture(t: TestContext) {
  verified = true;
  const mem = await memory();
  const agent = { cli: 'codex' as const };
  const profile = idOf(agent);
  const access = {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    liveInstalls: true,
    sources: {},
    folders: []
  };
  await mem.setSetting('access', access);
  const { id: chat } = await createChat({});
  const source = join(home, chat);
  const project = '~/' + chat;
  mkdirSync(source);
  git(source, 'init', '-b', 'main');
  git(source, 'config', 'commit.gpgsign', 'false');
  git(source, 'config', 'user.name', 'Orchard');
  git(source, 'config', 'user.email', 'orchard@example.invalid');
  writeFileSync(join(source, '.gitignore'), 'out.log\n');
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'Base');
  git(source, 'switch', '--quiet', '-c', 'review');
  writeFileSync(join(source, 'review.txt'), 'A fresh orchard map');
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'New PR');
  sha = git(source, 'rev-parse', 'HEAD');
  git(source, 'switch', '--quiet', 'main');
  await mem.setSetting(projectKey(chat), project);
  await mem.setSetting(isolationKey(chat), true);
  await mem.setSetting(chatChoiceKey(chat), { profile, mode: 'auto', autoProject: project });
  const start = await beginWork(chat, source, 'local', undefined, false);
  assert.ok(start.ok, start.ok ? '' : start.message);
  const { id, folder, worktree } = start.session;
  const tree = worktree!;
  git(folder, 'commit', '--allow-empty', '-m', 'Previous PR');
  writeFileSync(join(folder, 'out.log'), 'kept');
  assert.ok(setPreset(chat, id, profile, 'auto', true));
  assert.ok(setNativeWork(sessionOf(chat)!, { root: '', connections: [] }));
  assert.ok(addSessionCli(start.session, 'fixture', [], 'account'));
  assert.ok(setCommitsFine(chat, true));
  const old = {
    repo,
    number: 652,
    sha: git(folder, 'rev-parse', 'HEAD'),
    branch: tree.branch,
    base: 'main',
    state: 'merged' as const,
    merge: false,
    until: Date.now() + 60000,
    account: '7',
    profile,
    auto: true
  };
  await linkPull(chat, { repo, number: 652, sha: old.sha, kind: 'published', state: 'waiting' });
  await save(chat, old);
  const turn = openTurn({
    chat,
    agent,
    mode: 'auto',
    access,
    question: 'Check out PR #644',
    firstLine: 1,
    now: new Date()
  })!;
  turn.write!.previewIntent = { pr: 644 };
  turn.write!.macCommand = { signal: turn.signal, decision: () => {} };
  t.after(() => {
    closeTurn(turn);
    stopSession(chat);
  });
  const prepare = (text: string) => prepareAutoProject(chat, text, agent, project, turn.signal);
  const post = async (session = id) =>
    (
      await POST({
        params: { id: chat },
        request: new Request('http://localhost/', {
          method: 'POST',
          body: JSON.stringify({ switchWorktree: true, session })
        })
      } as Parameters<typeof POST>[0])
    ).json();
  const check = async () => {
    const next = sessionOf(chat)!;
    assert.notEqual(next.id, id);
    assert.notEqual(next.folder, folder);
    assert.equal(next.cli, undefined);
    assert.equal(next.preset?.native, undefined);
    assert.equal(next.commitsFine, null);
    assert.equal(next.preset?.commands, true);
    assert.equal(git(folder, 'rev-parse', 'HEAD'), old.sha);
    assert.equal(readFileSync(join(folder, 'out.log'), 'utf8'), 'kept');
    assert.deepEqual(
      (await mem.getSetting<{ folder: string }[]>(previousTreesKey(chat)))?.map((t) => t.folder),
      [folder]
    );
    assert.equal((await chatCheckouts([chat])).length, 2);
    return next;
  };
  return { chat, id, tree, mem, turn, old, folder, prepare, post, check };
}
async function answer(yes: boolean) {
  for (let i = 0; i < 250 && !permitAsks().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const card = permitAsks()[0];
  assert.ok(card);
  assert.ok(answerPermit(card.id, card.code, yes));
  return card;
}
test(
  'managed checkout keeps the old commit and ignored output and checkpoints subsequent edits in the new tree',
  options,
  async (t) => {
    const { chat, turn, mem, check } = await fixture(t);
    const answerId = crypto.randomUUID();
    await withCheckpoint(chat, answerId, async () => {
      turn.rebindCheckpoint = checkpointRebinder(chat);
      const result = await checkoutPull(turn, 644);
      assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
      const next = await check();
      assert.equal(turn.project, next.folder);
      assert.equal(turn.write!.session!.id, next.id);
      assert.deepEqual(
        turn.write!.roots.map((r) => r.path),
        [next.folder]
      );
      assert.equal(turn.write!.previewIntent?.checkoutHead, sha);
      assert.ok(existsSync(join(next.folder, 'review.txt')));
      const { handleLocalMcp } = await import('#lib/server/live/server.ts');
      const response = await handleLocalMcp(
        new Request('http://127.0.0.1/mcp/local', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer ' + turn.token,
            'mcp-protocol-version': '2025-06-18'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'read_file', arguments: { path: 'review.txt' } }
          })
        })
      );
      assert.match(await response.text(), /A fresh orchard map/);
      assert.equal(await load(chat), null);
      const links = await mem.getSetting<Record<string, { state: string }>>('linked-pulls:' + chat);
      assert.equal(links?.[repo + '#652'].state, 'merged');
      writeFileSync(join(next.folder, 'after.txt'), 'new work');
    });
    const row = await mem.db.query(
      'select folder,files_changed from turn_checkpoints where turn_id=$1',
      [answerId]
    );
    assert.deepEqual(row.rows, [{ folder: turn.project, files_changed: 1 }]);
  }
);
for (const yes of [false, true])
  test('dirty worktree needs a separate decision: ' + yes, options, async (t) => {
    const { turn, folder, chat, id, check, prepare } = await fixture(t);
    const path = join(folder, 'draft.txt');
    writeFileSync(path, 'unsaved');
    assert.equal(await prepare('Check out PR #644'), undefined);
    const result = checkoutPull(turn, 644);
    assert.match((await answer(yes)).local!.detail, /untouched/);
    assert.equal((await result).actionOutcome === 'changed', yes);
    if (yes) await check();
    else {
      assert.equal(sessionOf(chat)?.id, id);
      assert.equal((await chatCheckouts([chat])).length, 1);
    }
    assert.equal(readFileSync(path, 'utf8'), 'unsaved');
  });
for (const ended of [false, true])
  for (const request of ['Check out PR #644', 'Fix the search results'])
    test(
      'approved Auto project starts fresh for ' +
        request +
        ' after ' +
        (ended ? 'ending' : 'merging'),
      options,
      async (t) => {
        const { chat, prepare, check } = await fixture(t);
        if (ended) {
          stopSession(chat);
          const view = await (
            await GET({ params: { id: chat }, url: new URL('http://localhost/') } as Parameters<
              typeof GET
            >[0])
          ).json();
          assert.equal(view.project.resumeSettled, true);
        }
        assert.equal(await prepare('What did that PR change?'), undefined);
        assert.equal(await prepare('Write a summary of that work'), undefined);
        assert.equal(await prepare('Create a calendar event'), undefined);
        assert.ok(await prepare(request));
        assert.ok(await pristine((await check()).worktree!));
      }
    );
test(
  'switch API rejects stale and busy sessions and preserves an unresolved watch',
  options,
  async (t) => {
    const { chat, old, folder, post, check, prepare } = await fixture(t);
    await save(chat, { ...old, state: 'ciFailed' });
    assert.equal(await prepare('Check out PR #644'), undefined);
    assert.equal((await post('other')).ok, false);
    const stop = boxRunning(folder);
    try {
      assert.equal((await post()).ok, false);
    } finally {
      stop();
    }
    const response = await post();
    assert.ok(response.ok, response.message);
    assert.equal(response.view.session.id, (await check()).id);
    assert.equal((await load(chat))?.state, 'ciFailed');
  }
);
test('a failed preparation retains both trees and the original session', options, async (t) => {
  const { chat, tree, id, turn, mem } = await fixture(t);
  const result = await switchWorktree({
    chat,
    previous: tree,
    expectedSessionId: id,
    signal: turn.signal,
    trigger: 'checkout-pr',
    setup: false,
    prepareNewTree: async () => false
  });
  assert.equal(result.ok, false);
  assert.equal(sessionOf(chat)?.id, id);
  assert.deepEqual(await mem.getSetting(treeKey(chat)), tree);
  assert.equal((await chatCheckouts([chat])).length, 2);
});
async function finish(turn: LiveTurn) {
  const action = turn.afterReply!;
  assert.ok(action);
  delete turn.afterReply;
  return action.run();
}
for (const native of [false, true])
  test(
    'new_worktree asks even in Auto and waits for native replies: ' + native,
    options,
    async (t) => {
      const { turn, chat, id, check } = await fixture(t);
      if (native) turn.native = {} as LiveTurn['native'];
      const request = () => sessionAction(turn, 'new_worktree', turn.signal);
      const declined = request();
      await answer(false);
      assert.ok((await declined).refused);
      const pending = request();
      await answer(true);
      const result = await pending;
      if (native) {
        assert.equal(sessionOf(chat)?.id, id);
        assert.equal((await finish(turn)).actionOutcome, 'changed');
      } else assert.equal(result.actionOutcome, 'changed');
      await check();
    }
  );
test(
  'verified native checkout runs after reply and cannot overwrite earlier edits',
  options,
  async (t) => {
    const { turn, chat, id, check } = await fixture(t);
    turn.native = {} as LiveTurn['native'];
    turn.write!.files.add('edited');
    assert.match((await checkoutPull(turn, 644)).notes[0], /Finish this turn/);
    turn.write!.files.clear();
    const result = checkoutPull(turn, 644);
    await answer(true);
    assert.equal((await result).actionOutcome, 'read');
    assert.equal(sessionOf(chat)?.id, id);
    assert.equal((await finish(turn)).actionOutcome, 'changed');
    await check();
  }
);
for (const native of [false, true])
  test('unverified revision requires managed commit review: ' + native, options, async (t) => {
    const { turn, chat, id } = await fixture(t);
    verified = false;
    if (native) turn.native = {} as LiveTurn['native'];
    const pending = checkoutPull(turn, 644);
    const card = await answer(native);
    const result = await pending;
    if (native) assert.match(result.notes[0], /Native tools cannot/);
    else assert.ok(card.fields.some((f) => f.name === 'Commit' && f.value === sha));
    assert.equal(sessionOf(chat)?.id, id);
    assert.equal((await chatCheckouts([chat])).length, 1);
  });

test(
  'a team run or running command blocks checkout before requesting approval',
  options,
  async (t) => {
    const { turn, folder, chat, id } = await fixture(t);
    const { workers } = await import('#lib/server/workflows/active.ts');
    workers.set(chat, {} as NonNullable<ReturnType<typeof workers.get>>);
    try {
      assert.match((await checkoutPull(turn, 644)).notes[0], /team run/);
    } finally {
      workers.delete(chat);
    }
    const stop = boxRunning(folder);
    try {
      assert.match((await checkoutPull(turn, 644)).notes[0], /commands/);
    } finally {
      stop();
    }
    assert.equal(sessionOf(chat)?.id, id);
    assert.equal((await chatCheckouts([chat])).length, 1);
    assert.equal(permitAsks().length, 0);
  }
);

test('Auto rechecks local edits and the watch after preparation', options, async (t) => {
  const { turn, chat, id, old, tree, folder } = await fixture(t);
  const attempt = (change: () => Promise<void>) =>
    switchWorktree({
      chat,
      previous: tree,
      expectedSessionId: id,
      signal: turn.signal,
      trigger: 'checkout-pr',
      setup: false,
      requireClean: true,
      prepareNewTree: async () => {
        await change();
        return true;
      }
    });
  assert.equal((await attempt(() => save(chat, { ...old, state: 'monitoring' }))).ok, false);
  assert.equal((await load(chat))?.state, 'monitoring');
  await save(chat, old);
  assert.equal(
    (await attempt(async () => writeFileSync(join(folder, 'draft.txt'), 'new edits'))).ok,
    false
  );
  assert.equal(sessionOf(chat)?.id, id);
  assert.equal((await chatCheckouts([chat])).length, 3);
});
