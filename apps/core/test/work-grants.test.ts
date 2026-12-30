import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, before, after, beforeEach, afterEach } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const root = useThrowawayHome('work-grants', { scan: true, closeMemory: true });
const home = join(root, 'home');
const project = join(home, 'Code', 'saltmarsh');
const access = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true,
  liveWrites: true,
  liveInstalls: true
};
const mac = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { chatFromScreen, getChat, waiting } = await import('../src/lib/server/chats.ts');
const { GET, POST } = await import('../src/routes/api/chats/[id]/work/+server.ts');
const { startSession, stopSession, sessionOf, offer, clearOffers, deferGrant, setCommandsFine } =
  await import('../src/lib/server/live/session.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const { toolThrough } = await import('./tool-notes.ts');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
const { approveCommands } = await import('../src/lib/server/live/command-access.ts');
let id: string;
let answerId: string;
let path: string;
const post = async (body: object) =>
  (
    await POST({
      params: { id },
      request: new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) })
    } as Parameters<typeof POST>[0])
  ).json();
const read = async () => (await GET({ params: { id } } as Parameters<typeof GET>[0])).json();
const waitUntil = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done());
};
before(() => {
  useEmbedder(ownAxes());
  mkdirSync(project, { recursive: true });
  path = realpathSync(project);
  writeFileSync(join(project, 'notes.txt'), 'A fixture');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', project, '-c', 'core.hooksPath=/dev/null', ...args], {
      env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    });
  git('init', '-q');
  git('config', 'user.name', 'Wren Calder');
  git('config', 'user.email', 'wren@example.invalid');
  git('add', 'notes.txt');
  git('commit', '--no-gpg-sign', '-qm', 'Fixture');
});
beforeEach(async () => {
  await (await memory()).setSetting('access', access);
  id = await chatFromScreen([
    { question: 'Check this project', answer: 'I need access to the project.' }
  ]);
  answerId = (await getChat(id))!.messages.at(-1)!.id;
});
afterEach(async () => {
  await waitUntil(() => !waiting(id).thinking);
  useCliRunner(null);
  stopSession(id);
  clearOffers(id);
});
after(() => useEmbedder(null));

function start() {
  const result = startSession(id, path, access);
  assert.ok(result.ok);
  return result.session;
}
async function decide(allow: boolean) {
  await waitUntil(() => permitAsks().some((p) => p.chat === id));
  const p = permitAsks().find((p) => p.chat === id)!;
  assert.ok(p.local?.commands);
  assert.ok(answerPermit(p.id, p.code, allow));
  assert.ok(!answerPermit(p.id, p.code, allow));
}
test(
  'a command waits for approval, returns its output in the same run and keeps downloads separate',
  { skip: !mac },
  async (t) => {
    start();
    const stop = new AbortController();
    t.after(() => stop.abort());
    let output = '';
    const fake = fakeCli(async (run) => {
      output = await toolThrough(run, 'run_command', {
        command: 'printf "%s-%s" approved fixture'
      });
      return { text: 'Done.' };
    });
    useCliRunner(fake.runner);
    const question = 'Run the check.';
    const result = answerQuestion({
      chat: id,
      answerId,
      question,
      progress: new AnswerProgress(question, []),
      signal: stop.signal
    });
    await decide(true);
    await result;
    assert.match(output, /approved-fixture/);
    assert.equal(fake.runs.length, 1);
    assert.ok(sessionOf(id)?.commandsFine);
    assert.ok(!sessionOf(id)?.fetchesFine);
  }
);

test(
  'decline, replacement and revocation leave a pending command off',
  { skip: !mac },
  async () => {
    for (const change of ['decline', 'replace', 'revoke']) {
      const session = start();
      const decision = approveCommands(id, session, new AbortController().signal, () =>
        assert.fail('unexpected expiry')
      );
      await waitUntil(() => permitAsks().some((p) => p.chat === id));
      if (change === 'replace') start();
      if (change === 'revoke')
        await (await memory()).setSetting('access', { ...access, liveWrites: false });
      await decide(change !== 'decline');
      assert.equal(await decision, false);
      assert.ok(!sessionOf(id)?.commandsFine);
    }
  }
);

test(
  'only the latest worktree offer can continue and only once',
  { skip: !mac && 'worktree creation uses the Mac sandbox' },
  async () => {
    const fake = fakeCli(() => ({ text: 'Project checked.' }));
    useCliRunner(fake.runner);
    offer(id, path, undefined, 'older');
    assert.equal((await read()).offers[0].answerId, undefined);
    offer(id, path, undefined, answerId);
    assert.equal((await read()).offers[0].answerId, answerId);
    const choice = { start: path, checkout: 'head', continue: true, answerId };
    const results = await Promise.all([post(choice), post(choice)]);
    assert.equal(results.filter((r) => r.continued).length, 1);
    assert.ok(sessionOf(id)?.worktree);
    await waitUntil(() => !waiting(id).thinking);
    assert.equal(fake.runs.length, 1);
    const messages = (await getChat(id))!.messages;
    assert.equal(messages.filter((m) => m.role === 'you').length, 1);
  }
);

test('a live worktree handoff owns its continuation even if the client also requests one', async () => {
  const { waitForWork, workRequest } = await import('../src/lib/server/live/work-wait.ts');
  const fake = fakeCli(() => ({ text: 'Unexpected.' }));
  useCliRunner(fake.runner);
  offer(id, path, undefined, answerId);
  const wait = waitForWork(id, 'start', path, new AbortController().signal, () => {});
  const requestId = workRequest(id, 'start', path);
  const result = await post({
    start: path,
    checkout: 'current',
    requestId,
    answerId,
    continue: true
  });
  assert.ok(result.ok);
  assert.equal(await wait, sessionOf(id)?.id);
  assert.equal(result.continued, false);
  assert.equal(fake.runs.length, 0);
});

test('start only, stale requests and declined offers never resume', async () => {
  const fake = fakeCli(() => ({ text: 'Unexpected.' }));
  useCliRunner(fake.runner);
  for (const action of ['decline', 'only', 'stale', 'unrelated']) {
    if (action !== 'unrelated') offer(id, path, undefined, action === 'stale' ? 'older' : answerId);
    const result = await post(
      action === 'decline'
        ? { notNow: true, session: path, continue: true, answerId }
        : { start: path, checkout: 'current', continue: action !== 'only', answerId }
    );
    assert.equal(result.ok, true);
    assert.ok(!result.continued);
    stopSession(id);
  }
  assert.equal(fake.runs.length, 0);
});
for (const kind of ['commandsFine', 'fetchesFine', 'commitsFine'] as const) {
  test(
    'a deferred ' + kind + ' approval is bound to its session and requires explicit continuation',
    { skip: !mac },
    async () => {
      const fake = fakeCli(() => ({ text: 'Done.' }));
      useCliRunner(fake.runner);
      const session = start();
      if (kind === 'fetchesFine') setCommandsFine(id, session.id, true);
      const choice = { session: session.id, [kind]: true, answerId };
      assert.equal((await post({ ...choice, continue: true })).continued, false);
      await post({ ...choice, [kind]: false });
      deferGrant({ chat: id, session, answerId }, kind);
      assert.equal((await read()).session.grant?.kind, kind);
      assert.ok((await post({ session: session.id, dismissGrant: answerId })).ok);
      assert.ok(!sessionOf(id)?.[kind]);
      assert.equal((await read()).session.grant, undefined);
      deferGrant({ chat: id, session, answerId }, kind);
      assert.equal((await post(choice)).continued, false);
      await post({ ...choice, [kind]: false });
      deferGrant({ chat: id, session, answerId }, kind);
      const both = await Promise.all([
        post({ ...choice, continue: true }),
        post({ ...choice, continue: true })
      ]);
      assert.equal(both.filter((r) => r.continued).length, 1);
      await waitUntil(() => !waiting(id).thinking);
      assert.equal(fake.runs.length, 1);
    }
  );
}

for (const flag of ['commandsFine', 'fetchesFine'] as const)
  test(
    'session details settle ' + flag + ' on the matching checkout',
    { skip: !mac },
    async (t) => {
      const { approveDownloads } = await import('#lib/server/live/fetches.ts');
      const session = start();
      const stop = new AbortController();
      t.after(() => stop.abort());
      if (flag === 'fetchesFine') setCommandsFine(id, session.id, true);
      const pending =
        flag === 'commandsFine'
          ? approveCommands(id, session, stop.signal, () => assert.fail('expired'))
          : approveDownloads(id, sessionOf(id)!, 'npm ci', stop.signal);
      await waitUntil(() => permitAsks().some((p) => p.chat === id));
      assert.ok((await post({ session: session.id, [flag]: true })).ok);
      assert.ok(!permitAsks().some((p) => p.chat === id));
      assert.equal(await pending, true);
    }
  );

test('a handoff without a workspace reports the blocker instead of waiting for a local grant', async (t) => {
  let receipt = '';
  const fake = fakeCli(async (run) => {
    receipt = await toolThrough(run, 'offer_work_session', { path });
    return { text: 'I need the parent to assign a workspace.' };
  });
  useCliRunner(fake.runner);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const question = 'Run the project checks';
  const progress = new AnswerProgress(question, []);
  let done = false;
  const answer = answerQuestion({
    chat: id,
    context: 'handoff:parent',
    question,
    progress,
    signal: stop.signal
  }).finally(() => (done = true));
  await waitUntil(() => done || !!progress.view().workApproval);
  assert.equal(progress.view().workApproval, undefined);
  await answer;
  assert.match(receipt, /parent/i);
  assert.equal((await read()).offers.length, 0);
});
