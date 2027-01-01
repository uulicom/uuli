import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import type { Worker } from '#lib/server/workflows/active.ts';

const home = realpathSync(
  join(useThrowawayHome('blocked-check', { scan: true, closeMemory: true }), 'home')
);
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const { reviewableCheck } = await import('#lib/server/live/mac-command.ts');

const { permissionFailure } = await import('#lib/server/live/box.ts');
const blockedCheck = (command: string, output: string) =>
  permissionFailure(output) && reviewableCheck(command);

test('only simple checks with permission evidence can prompt', () => {
  assert.ok(
    blockedCheck(
      'node --experimental-test-module-mocks --test test/box.test.ts',
      'sandbox_apply: Operation not permitted'
    )
  );
  assert.ok(blockedCheck('npm run check-types', 'EPERM'));
  assert.ok(!blockedCheck('npm test', '1 assertion failed'));
  for (const command of [
    'npm install',
    'git push',
    'npm test; git push',
    'node --test $(echo test)',
    'node --test --import=foo',
    'npm run deploy'
  ])
    assert.ok(!blockedCheck(command, 'EACCES'));
});

test(
  'Auto routes a blocked test to the parent once, resumes and respects revocation',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { memory } = await import('@uuli/memory');
    const { createChat } = await import('#lib/server/chats.ts');
    const { beginWork } = await import('#lib/server/live/worktree.ts');
    const { restrictWorkerSession, sessionOf, setCommandsFine, stopSession } =
      await import('#lib/server/live/session.ts');
    const { activateWorkerPermissions, envelopePermissions, updateWorkerMode } =
      await import('#lib/server/live/worker-grants.ts');
    const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
    const { workers } = await import('#lib/server/workflows/active.ts');
    const { permitAsks, answerPermit } = await import('#lib/server/ai/permits.ts');
    const { runCommand } = await import('#lib/server/live/writes.ts');
    const access = {
      aiReadsText: true,
      agent: { cli: 'claude' as const },
      liveReads: true,
      liveWrites: true,
      folders: [],
      sources: {}
    };
    await (await memory()).setSetting('access', access);
    const repo = join(home, 'Garden');
    mkdirSync(repo);
    execFileSync('git', ['init', '-b', 'main', repo]);
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-m',
      'Start'
    ]);
    const { id: parent } = await createChat({});
    const { id: chat } = await createChat({});
    const made = await beginWork(chat, repo, 'head');
    assert.ok(made.ok, made.ok ? '' : made.message);
    const s = made.session;
    const card = async (expectedChat = parent) => {
      for (let i = 0; i < 300 && !permitAsks().length; i++)
        await new Promise((r) => setTimeout(r, 20));
      const ask = permitAsks()[0];
      assert.ok(ask?.local?.macCommand);
      assert.equal(ask.chat, expectedChat);
      return ask;
    };
    assert.ok(setCommandsFine(chat, s.id, true));
    const solo = openTurn({
      mode: 'auto',
      agent: access.agent,
      access,
      firstLine: 1,
      now: new Date(),
      chat,
      question: 'Check this project.'
    })!;
    solo.write!.macCommand = { signal: solo.signal, decision: () => {} };
    try {
      writeFileSync(
        join(s.folder, 'long.js'),
        "console.log('EPERM');console.log('x'.repeat(16000));process.exit(1)"
      );
      const failed = runCommand(solo, 'node --test long.js', undefined, 30);
      const request = await card(chat);
      assert.ok(answerPermit(request.id, request.code, false));
      assert.ok((await failed).refused);
    } finally {
      closeTurn(solo);
    }
    assert.ok(restrictWorkerSession(chat, s.id));
    const controller = new AbortController();
    const release = activateWorkerPermissions(
      s,
      envelopePermissions(parent, [], {
        version: 1,
        project: { path: s.worktree!.source, baseBranch: 'main' },
        posture: 'auto_worktree',
        approvedProviders: [{ cli: 'claude', profileId: 'primary' }],
        allowLocalPreviews: false,
        maxConcurrency: 4
      }),
      controller.signal,
      'auto'
    );
    assert.ok(release);
    const turn = openTurn({
      agent: access.agent,
      access,
      firstLine: 1,
      now: new Date(),
      chat,
      question: 'Run tests.'
    })!;
    const worker = { controller, task: { id: 'test' }, run: { parent_chat_id: parent } } as Worker;
    turn.teamWorker = worker;
    workers.set(chat, worker);
    const run = (file: string) => runCommand(turn, 'node --test ' + file, undefined, 30);
    try {
      for (const file of ['one.js', 'two.js', 'three.js'])
        writeFileSync(
          join(s.folder, file),
          `require('node:child_process').execFileSync('/usr/bin/sandbox-exec',['-p','(version 1)(allow default)','/usr/bin/true']);`
        );
      writeFileSync(join(s.folder, 'ordinary.js'), 'process.exit(1)');
      assert.ok(!(await run('ordinary.js')).commandSucceeded);
      writeFileSync(
        join(s.folder, 'changed.js'),
        "require('node:fs').writeFileSync('artifact.txt','done'); throw Error('EPERM')"
      );
      assert.ok(!(await run('changed.js')).commandSucceeded);
      assert.equal(permitAsks().length, 0);
      const first = run('one.js');
      const ask = await card();
      assert.ok(ask.fields.some((f) => f.value === 'node --test one.js'));
      assert.ok(answerPermit(ask.id, ask.code, true));
      const result = await first;
      assert.ok(result.commandSucceeded, JSON.stringify(result));
      assert.match(result.heading!, /outside the sandbox/);
      assert.equal(sessionOf(chat)?.commandsFine, false);
      const second = run('two.js');
      const denied = await card();
      assert.ok(answerPermit(denied.id, denied.code, false));
      assert.ok((await second).refused);
      assert.ok((await run('two.js')).refused);
      assert.equal(permitAsks().length, 0);
      const third = run('three.js');
      const pending = await card();
      assert.ok(updateWorkerMode(chat, 'plan'));
      assert.ok(!(await third).commandSucceeded);
      assert.ok(!answerPermit(pending.id, pending.code, true));
    } finally {
      controller.abort();
      workers.delete(chat);
      closeTurn(turn);
      release();
      stopSession(chat);
    }
  }
);
