import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('auto-team-session', { scan: true, closeMemory: true, tmp: true });
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const gh = await import('#lib/server/live/github.ts');
let head = '',
  pushed = '',
  opened = 0;
const repo = 'orchard/maps';
mock.module('#lib/server/live/github.ts', {
  exports: {
    ...gh,
    origin: async () => repo,
    account: async () => '7',
    signedInUser: async () => ({ login: 'garden', id: '7' }),
    destination: async () => 'main',
    compareBase: async (_: string, _base: string, parent: string) => parent === head,
    push: async (_dir: string, name: string, sha: string) => {
      assert.equal(name, repo);
      pushed = sha;
    },
    openPull: async () => {
      opened++;
      return 42;
    },
    fetchCommit: async (_dir: string, name: string, sha: string) => {
      assert.equal(name, repo);
      assert.equal(sha, head);
      return sha;
    },
    forgeOutput: async (_cmd: string, args: string[]) =>
      JSON.stringify(
        args[1] === 'repos/' + repo
          ? { full_name: repo, default_branch: 'main' }
          : { ref: 'refs/heads/main', type: 'commit', sha: head }
      )
  }
});
const { mem, access, provider, parentTurn, agent } = await import('./worker-fixture.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { saveDefaults } = await import('#lib/server/folder-defaults.ts');
const { beginWork } = await import('#lib/server/live/worktree.ts');
const { setPreset, stopSession } = await import('#lib/server/live/session.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { permitAsks, watchPermits, answerPermit } = await import('#lib/server/ai/permits.ts');
const { chatChoiceKey } = await import('#lib/server/chat-models.ts');

test(
  'Auto discovers a revision, replaces a worker, checks a fix and opens a PR without cards',
  { skip: process.platform !== 'darwin', timeout: 60000 },
  async (t) => {
    const flags = {
      ...access,
      liveWrites: true,
      liveInstalls: true,
      autoCreateFiles: true,
      autoEditFiles: true
    };
    await mem.setSetting('access', flags);
    const cards: string[] = [];
    t.after(
      watchPermits((asks) => {
        for (const a of asks) {
          cards.push(a.local?.title ?? a.tool);
          queueMicrotask(() => answerPermit(a.id, a.code, false));
        }
      })
    );
    await mem.setSetting('maxConcurrentWorkers', 0);
    const root = join(realpathSync(process.env.UULI_SCAN_HOME!), 'Orchard');
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'Seed'
    ]);
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'orchard', version: '1.0.0', scripts: { dev: 'node server.cjs' } })
    );
    writeFileSync(
      join(root, 'server.cjs'),
      "require('http').createServer((_,r)=>r.end('orchrad')).listen(+process.env.PORT,'127.0.0.1')"
    );
    writeFileSync(join(root, '.gitignore'), 'package-lock.json\nnode_modules/\n');
    git('add', '.');
    git('commit', '-qm', 'Prepare project');
    head = git('rev-parse', 'HEAD');
    const folder = (await createFolder('Orchard'))!.id;
    const choice = { profile: provider.profileId, mode: 'auto' as const };
    await saveDefaults(folder, { project: '~/Orchard', isolated: true, choice }, undefined, {
      connections: []
    });
    const parent = (await createChat({ folder })).id;
    await mem.setSetting(chatChoiceKey(parent), choice);
    const session = await beginWork(parent, root, 'head', undefined, false);
    if (!session.ok) assert.fail(session.message);
    assert.ok(setPreset(parent, session.session.id, choice.profile, 'auto', true));
    const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
    const template = await parentTurn(t, parent);
    const turn = openTurn({
      chat: parent,
      agent,
      access: flags,
      mode: 'auto',
      firstLine: 1,
      now: new Date(),
      list: template.list,
      question: 'Open a PR'
    })!;
    t.after(() => closeTurn(turn));
    turn.canStartChats = true;
    turn.write!.macCommand = { signal: turn.signal, decision: () => {} };
    const { remoteAccess } = await import('#lib/server/live/remote-access.ts');
    const { observeDiscovery } = await import('#lib/server/workflows/revision-evidence.ts');
    const status = await remoteAccess(turn, { action: 'remote_status' }, turn.signal);
    assert.equal(
      JSON.parse(status.lines[0]?.passage?.passage ?? '{}').trackingState,
      'stale',
      JSON.stringify(status)
    );
    const query = { action: 'fetch' as const, branch: 'main', expectedSha: head };
    const fetched = await remoteAccess(turn, query, turn.signal);
    assert.equal(fetched.actionOutcome, 'changed', JSON.stringify(fetched));
    observeDiscovery(turn, query, fetched.lines);
    const request = {
      who: { name: 'Botanist', role: 'Check orchard trees' },
      task: 'Inspect trees.',
      mode: 'auto'
    };
    const start = await orchestration(turn, 'spawn_worker', {
      ...request,
      worktree: { revision: { kind: 'remote', branch: 'main', sha: head } }
    });
    const read = (result: typeof start) => JSON.parse(result.lines[0]?.passage?.passage ?? '{}');
    assert.equal(read(start).status, 'queued', JSON.stringify(start));
    const { runId } = read(start);
    await mem.db.query(
      "update workflow_tasks set status='failed' where run_id=$1 and stage_id=$2",
      [runId, read(start).workerId]
    );
    const callback = await parentTurn(t, parent);
    callback.mode = 'auto';
    callback.teamRun = runId;
    callback.coordinating = true;
    const next = await orchestration(callback, 'spawn_worker', {
      ...request,
      task: 'Examine leaves.',
      replacesWorkerId: read(start).workerId,
      runId
    });
    assert.equal(read(next).status, 'queued', JSON.stringify(next));
    const { runCommand, commit, editFile } = await import('#lib/server/live/writes.ts');
    const { manageServer, stopPreview } = await import('#lib/server/live/dev-server.ts');
    const { publish } = await import('#lib/server/live/pull-request.ts');
    const run = async (command: string) => {
      const r = await runCommand(turn, command, undefined, 30);
      assert.ok(r.commandSucceeded, JSON.stringify(r));
    };
    await run('npm install');
    await run('node --check server.cjs');
    t.after(() => stopPreview(session.session.id));
    const lease = await manageServer(turn, { action: 'lease' });
    const port = Number(lease.notes[0].match(/127[.]0[.]0[.]1:([0-9]+)/)?.[1]);
    assert.ok(port, JSON.stringify(lease));
    const server = await manageServer(turn, { action: 'start', command: 'npm run dev', port });
    assert.equal(server.actionOutcome, 'changed', JSON.stringify(server));
    const page = async () => await (await fetch('http://127.0.0.1:' + port)).text();
    assert.equal(await page(), 'orchrad');
    await stopPreview(session.session.id);
    const edit = await editFile(
      turn,
      join(session.session.folder, 'server.cjs'),
      'orchrad',
      'orchard',
      false
    );
    assert.ok(edit.appliedFile, JSON.stringify(edit));
    await run('node --check server.cjs');
    const restarted = await manageServer(turn, { action: 'start', command: 'npm run dev', port });
    assert.equal(restarted.actionOutcome, 'changed', JSON.stringify(restarted));
    assert.equal(await page(), 'orchard');
    await stopPreview(session.session.id);
    const saved = await commit(turn, 'Fix the orchard label');
    assert.match(JSON.stringify(saved), /Committed 1 file/);
    const pr = await publish(turn, 'Fix the orchard label', 'create');
    assert.equal(pr.actionOutcome, 'changed', JSON.stringify(pr));
    assert.equal(opened, 1);
    assert.equal(pushed, git('-C', session.session.folder, 'rev-parse', 'HEAD'));
    assert.deepEqual(cards, []);
    assert.ok(!permitAsks().some((p) => p.chat === parent));
    stopSession(parent);
    assert.ok((await orchestration(callback, 'check_workers', { runId })).refused);
  }
);
