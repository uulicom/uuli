import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import type { Worker } from '#lib/server/workflows/active.ts';

const dir = realpathSync(useThrowawayHome('auto-team', { scan: true, tmp: true }));
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', {
  exports: { ...homes, macDesktop: () => process.platform === 'darwin' }
});
const { team, access, agent, mem, db, plan, parentTurn } = await import('./worker-fixture.ts');
const { beginWork } = await import('#lib/server/live/worktree.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { restrictWorkerSession } = await import('#lib/server/live/session.ts');
const { activateWorkerPermissions, activeWorkerGrant } =
  await import('#lib/server/live/worker-grants.ts');
const { writeFile, runCommand } = await import('#lib/server/live/writes.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { stopRun } = await import('#lib/server/workflows/runner.ts');
const { enqueueNotice, wakesIdle } = await import('#lib/server/workflows/wakeups.ts');
const { manageServer, previewRows, stopPreview, previewActive } =
  await import('#lib/server/live/dev-server.ts');
const { workerPreviewSession } = await import('#lib/server/live/preview-session.ts');
const { askQuestions, openPermitCall, permitAsks } = await import('#lib/server/ai/permits.ts');
const { saveFiles } = await import('#lib/server/chat-files.ts');
const { offerReferences, withReferences } = await import('#lib/server/workflows/references.ts');

test(
  'Auto builds a project, repairs the live preview, and stops the entire team',
  { skip: process.platform !== 'darwin', timeout: 90000 },
  async (t) => {
    const repo = join(dir, 'home', 'Garden');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Start'
      ],
      { cwd: repo }
    );
    const flags = { ...access, liveWrites: true, liveInstalls: true };
    await mem.setSetting('access', flags);
    await mem.setSetting('maxConcurrentWorkers', 0);
    const a = await team(t, ['running', 'running'], undefined, {
      ...plan,
      posture: 'auto_worktree',
      project: { path: repo, baseBranch: 'main' },
      allowLocalPreviews: true,
      allowPackageInstalls: true
    });
    const parent = await parentTurn(t, a.parent);
    await saveFiles(db, parent.list!.line!, [{ marker: '[#File 1]', text: 'Use green keys' }]);
    a.run.stages[0].teamFiles = (await offerReferences(parent))!.references;
    await db.query('update workflow_runs set stages=$2 where id=$1', [
      a.id,
      JSON.stringify(a.run.stages)
    ]);
    const [task, second] = a.rows;
    const chat = task.child_chat_id!;
    const made = await beginWork(chat, repo, 'head');
    assert.ok(made.ok, made.ok ? '' : made.message);
    const s = made.session;
    assert.ok(restrictWorkerSession(chat, s.id));
    const controller = new AbortController(),
      other = new AbortController();
    const worker: Worker = { task, run: a.run, controller, turnSession: s.id };
    workers.set(chat, worker);
    workers.set(second.child_chat_id!, { task: second, run: a.run, controller: other });
    worker.releaseGrant = activateWorkerPermissions(
      s,
      a.run.stages[0].permissions!,
      controller.signal,
      'auto'
    );
    assert.ok(worker.releaseGrant);
    t.after(() => {
      controller.abort();
      other.abort();
    });
    // The in-memory launch predates a mid-run file approval.
    worker.run = structuredClone(a.run);
    worker.run.stages[0].teamFiles = [];
    await withReferences(worker, chat, agent, async ({ attachments }) =>
      assert.equal(attachments[0].text, 'Use green keys')
    );
    const turn = openTurn({
      chat,
      agent,
      access: flags,
      now: new Date(),
      firstLine: 1,
      question: 'Build the project',
      signal: controller.signal
    })!;
    t.after(() => closeTurn(turn));
    const file = (name: string) => join(s.folder, name);
    const write = async (name: string, body: string) => {
      const r = await writeFile(turn, file(name), body);
      assert.ok(r.appliedFile, JSON.stringify(r));
    };
    const shell = (cmd: string) => runCommand(turn, cmd, undefined, 30);
    const run = async (cmd: string) => {
      const r = await shell(cmd);
      assert.ok(r.commandSucceeded, JSON.stringify(r));
    };
    await write(
      'package.json',
      JSON.stringify({
        name: 'garden',
        version: '1.0.0',
        scripts: {
          postinstall: "node -e \"require('fs').writeFileSync('installed','yes')\"",
          dev: 'node scripts/server.cjs',
          test: 'node --test app.test.cjs'
        }
      })
    );
    await write('vite.config.ts', 'export default {}');
    await write('index.html', 'first');
    await write('src/app.ts', 'export const key = "green"');
    await write('app.test.cjs', "require('assert').ok(require('fs').existsSync('src/app.ts'))");
    await write(
      'scripts/verify.mjs',
      "import fs from 'node:fs'; for(const d of ['node_modules/.vite-temp','dist']){fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/built','yes')}"
    );
    await run(
      [
        'git init -q "$TMPDIR/fixture"',
        'git -C "$TMPDIR/fixture" config user.name Test',
        'git -C "$TMPDIR/fixture" config user.email test@example.invalid',
        'git -C "$TMPDIR/fixture" commit --allow-empty -qm fixture',
        'git -C "$TMPDIR/fixture" worktree add --detach "$TMPDIR/linked" HEAD'
      ].join(' && ')
    );
    await run('git status --short && git diff --check && git log -1 --oneline | grep .');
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
          params: { name: 'inspect_git', arguments: { action: 'status' } }
        })
      })
    );
    assert.match(await response.text(), /index\.html/);
    await run('npm install');
    assert.ok(existsSync(file('installed')));
    await run('npx --version && node scripts/verify.mjs && npm test');
    assert.ok(existsSync(file('dist/built')) && existsSync(file('node_modules/.vite-temp/built')));
    await write('dist/extra', 'built');
    mkdirSync(join(dir, 'uuli'), { recursive: true });
    writeFileSync(join(dir, 'uuli', 'private'), 'private fixture');
    const login = join(dir, 'login', '.ssh');
    mkdirSync(login, { recursive: true });
    writeFileSync(join(login, 'config'), 'secret fixture');
    for (const cmd of [
      'touch "' + join(repo, 'outside') + '"',
      'cat "' + join(login, 'config') + '"',
      'cat "' + join(dir, 'uuli', 'private') + '"',
      'echo nope > .git',
      'git add index.html',
      'git commit -m forbidden',
      'git -C "$TMPDIR/fixture" commit -m fixture && git push',
      'git push'
    ]) {
      const result = await shell(cmd);
      assert.ok(!result.commandSucceeded, cmd);
    }
    assert.ok(!existsSync(join(repo, 'outside')));
    const preview = {
      ...turn,
      write: {
        ...turn.write!,
        session: workerPreviewSession(s),
        macCommand: { signal: turn.signal, decision: () => {} }
      }
    };
    await write('scripts/server.cjs', 'process.exit(1)');
    t.after(() => stopPreview(s.id));
    const start = { action: 'start' as const, command: 'npm run dev' };
    const failed = await manageServer(preview, start);
    assert.match(JSON.stringify(failed), /stopped/);
    await write(
      'scripts/server.cjs',
      "require('http').createServer((_,r)=>r.end(require('fs').readFileSync('index.html'))).listen(+process.env.PORT,'127.0.0.1')"
    );
    const ready = await manageServer(preview, { action: 'restart' });
    assert.equal(ready.actionOutcome, 'changed', JSON.stringify(ready));
    const port = previewRows().find((r) => r.session === s.id)!.port;
    const url = 'http://127.0.0.1:' + port;
    assert.equal(await (await fetch(url)).text(), 'first');
    await write('index.html', 'updated');
    assert.equal(await (await fetch(url)).text(), 'updated');
    const restarted = await manageServer(preview, { action: 'restart', port });
    assert.equal(restarted.actionOutcome, 'changed', JSON.stringify(restarted));
    assert.equal(await (await fetch(url)).text(), 'updated');
    assert.equal(permitAsks().length, 0);
    for (let i = 3; i < 6; i++) {
      const next = await manageServer(preview, { action: 'restart', port });
      assert.equal(next.actionOutcome, 'changed', JSON.stringify(next));
    }
    assert.match(
      JSON.stringify(await manageServer(preview, { action: 'restart', port })),
      /six preview starts/
    );
    const child = shell('sleep 60 & echo $! > child.pid; wait');
    for (let i = 0; i < 250 && !existsSync(file('child.pid')); i++) await delay(20);
    const pid = Number(readFileSync(file('child.pid'), 'utf8'));
    assert.ok(pid > 1);
    process.kill(pid, 0);
    const waiting = second.child_chat_id!;
    const call = openPermitCall(
      { chat: waiting, scope: 'chat:' + waiting, where: 'A chat' },
      [],
      true
    );
    call.cancelQuestion = () => {};
    const question = askQuestions(
      call,
      'Codex',
      [{ id: 'choice', question: 'Which key?', multiple: false, choices: [] }],
      other.signal
    );
    for (let i = 0; i < 100 && !permitAsks().length; i++) await delay(10);
    assert.ok(permitAsks().some((q) => q.questions?.length));
    enqueueNotice(a.parent, a.id, task.id, 'Wake');
    assert.ok(!wakesIdle());
    const startTime = performance.now();
    assert.ok(await stopRun(a.id));
    assert.ok(performance.now() - startTime < 300);
    assert.ok(
      !activeWorkerGrant(s) && wakesIdle() && controller.signal.aborted && other.signal.aborted
    );
    assert.equal((await a.current()).status, 'cancelled');
    assert.deepEqual(
      (await a.tasks()).map((t) => t.status),
      ['cancelled', 'cancelled']
    );
    assert.equal(permitAsks().length, 0);
    await Promise.all([child, question]);
    await assert.rejects(fetch(url));
    assert.throws(() => process.kill(pid, 0));
    assert.ok(performance.now() - startTime < 2000);
    assert.ok(await stopRun(a.id));
    assert.equal(readFileSync(file('index.html'), 'utf8'), 'updated');
  }
);

test(
  'review rework targets the selected assignment and wakes the parent with context',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { settle } = await import('#lib/server/workflows/runner.ts');
    const { workerNotice, cancelWake } = await import('#lib/server/workflows/wakeups.ts');
    const { orchestration } = await import('#lib/server/workflows/tools.ts');
    const { projectKey } = await import('#lib/server/folder-defaults.ts');
    const { receipt } = await import('#lib/server/workflows/receipt.ts');
    const repo = join(dir, 'home', 'GardenReview');
    mkdirSync(repo);
    execFileSync('git', ['init', '-b', 'main', repo]);
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Base'
      ],
      { cwd: repo }
    );
    await mem.setSetting('access', { ...access, liveWrites: true });
    await mem.setSetting('maxConcurrentWorkers', 0);
    const a = await team(t, ['running', 'completed', 'running'], undefined, {
      ...plan,
      posture: 'auto_worktree',
      project: { path: repo, baseBranch: 'main' },
      allowPackageInstalls: true
    });
    await mem.setSetting(projectKey(a.parent), repo);
    const parent = await parentTurn(t, a.parent);
    const [builder, other, review] = a.rows;
    const made = await beginWork(builder.child_chat_id!, repo, 'head');
    assert.ok(made.ok);
    builder.workspace.checkout = made.session.folder;
    builder.workspace.contextLeftPct = 19;
    await db.query(
      "update workflow_tasks set target=jsonb_set(target,'{mode}','\"auto\"') where id=$1",
      [builder.id]
    );
    await settle(db, builder, receipt('built'), 'completed');
    await settle(
      db,
      review,
      receipt('fix', {
        findings: [
          { id: 'issue', summary: 'Repair the keys', severity: 'blocking', raisedBy: [review.id] }
        ]
      }),
      'completed'
    );
    cancelWake(a.id);
    const report = JSON.parse(workerNotice(a.run, review));
    assert.equal(report.openBlockers, 1);
    assert.equal(report.decisionOwner, 'parent');
    const finish = () =>
      orchestration(parent, 'control_workers', { runId: a.id, action: 'finish_run' });
    assert.ok((await finish()).refused);
    const assign = (workerIds: string[]) =>
      orchestration(parent, 'control_workers', {
        runId: a.id,
        action: 'rework',
        reviewerId: review.id,
        workerIds
      });
    assert.ok((await assign([builder.id, other.id])).refused);
    const assigned = await assign([builder.id]);
    assert.ok(!assigned.refused, JSON.stringify(assigned));
    assert.ok((await assign([builder.id])).refused);
    const [again, untouched] = await a.tasks();
    assert.equal(again.status, 'queued');
    assert.equal(again.child_chat_id, builder.child_chat_id);
    assert.equal(again.workspace.checkout, made.session.folder);
    assert.match(again.brief, /Repair the keys/);
    assert.equal(untouched.status, 'completed');
    assert.notEqual(untouched.child_chat_id, again.child_chat_id);
    const check = await orchestration(parent, 'check_workers', {
      runId: a.id,
      workerIds: [builder.id]
    });
    assert.ok(!check.refused, JSON.stringify(check));
    assert.equal(JSON.parse(check.lines[0].passage!.passage).workers[0].contextLeftPct, 19);
    await db.query("update workflow_tasks set status='running' where id=$1", [again.id]);
    await settle(db, again, receipt('fixed'), 'completed');
    assert.equal(wakesIdle(), false);
    cancelWake(a.id);
    const notice = JSON.parse(workerNotice(a.run, again));
    assert.ok((await finish()).refused);
    assert.deepEqual(notice.rework, { reviewerId: review.id, builderIds: [builder.id] });
    assert.equal(notice.contextLeftPct, 19);
    assert.equal(notice.consecutiveFailures, 0);
    const verify = await orchestration(parent, 'message_worker', {
      runId: a.id,
      workerId: review.id,
      message: 'Recheck the repaired keys.'
    });
    assert.ok(!verify.refused, JSON.stringify(verify));
    const refreshed = (await a.tasks()).find((task) => task.id === review.id)!;
    assert.deepEqual(refreshed.workspace.returnedTo, [builder.id]);
    await db.query("update workflow_tasks set status='running' where id=$1", [review.id]);
    await settle(db, refreshed, receipt('Verified the repair'), 'completed');
    cancelWake(a.id);
    assert.equal(refreshed.workspace.returnedTo, undefined);
    assert.equal(JSON.parse(workerNotice(a.run, refreshed)).openBlockers, undefined);
    for (let count = 1; count <= 2; count++) {
      const follow = await orchestration(parent, 'message_worker', {
        runId: a.id,
        workerId: again.id,
        message: 'Check CI again'
      });
      assert.ok(!follow.refused, JSON.stringify(follow));
      const [next] = await a.tasks();
      assert.equal(next.child_chat_id, builder.child_chat_id);
      assert.equal(next.workspace.checkout, made.session.folder);
      await db.query("update workflow_tasks set status='running' where id=$1", [again.id]);
      await settle(db, next, receipt('failed'), 'failed');
      cancelWake(a.id);
      assert.equal(JSON.parse(workerNotice(a.run, next)).consecutiveFailures, count);
    }
  }
);

test('SSR reload preserves live workers, grants, revocations and debounced notices until process exit', async (t) => {
  const a = await team(t);
  const first = await import('#lib/server/live/worker-grants.ts');
  const stage = a.run.stages[0];
  const task = a.rows[0],
    chat = task.child_chat_id!;
  const source = join(dir, 'main'),
    folder = join(dir, 'team');
  const session = {
    id: a.id,
    chat,
    folder,
    worktree: { source, folder, branch: 'uuli/team/reload' }
  } as import('#lib/server/live/session.ts').Session;
  const controller = new AbortController();
  const worker = { task, run: a.run, controller };
  workers.set(chat, worker);
  const grant = first.envelopePermissions(a.parent, ['reload-parent'], {
    ...plan,
    posture: 'auto_worktree',
    project: { path: source, baseBranch: 'main' }
  });
  let reviews = 0;
  const off = first.onWorkerGrant(session, () => reviews++);
  t.after(() => {
    off();
    controller.abort();
  });
  const reload = async (path: string) =>
    import(new URL('../src/lib/server/' + path + '.ts?reload=' + a.id, import.meta.url).href);
  const fresh: typeof first = await reload('live/worker-grants');
  const next: typeof import('#lib/server/workflows/active.ts') = await reload('workflows/active');
  const wakes: typeof import('#lib/server/workflows/wakeups.ts') =
    await reload('workflows/wakeups');
  assert.notEqual(fresh, first);
  assert.equal(next.workers.get(chat), worker);
  assert.ok(fresh.workerPermissionsCurrent(grant, chat));
  const release = fresh.activateWorkerPermissions(session, grant, controller.signal, 'auto');
  assert.ok(release);
  assert.equal(reviews, 1);
  assert.equal(activeWorkerGrant(session), fresh.activeWorkerGrant(session));
  const signal = activeWorkerGrant(session)!.signal;
  enqueueNotice(a.parent, a.id, task.id, 'ready', 60000);
  assert.equal(wakes.wakesIdle(), false);
  wakes.cancelWake(a.id, true);
  assert.ok(wakesIdle());
  first.revokeWorkerPermissions(['reload-parent']);
  assert.ok(signal.aborted);
  assert.equal(fresh.workerPermissionsCurrent(grant, chat), false);
  const renewed = fresh.envelopePermissions(a.parent, ['reload-parent'], stage.envelope!);
  assert.ok(first.workerPermissionsCurrent(renewed, chat));
  assert.ok(renewed.revision > grant.revision);
  // A new Node process cannot inherit the old approval through the database.
  const moduleUrl = new URL('../src/lib/server/live/worker-grants.ts', import.meta.url).href;
  const child = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'import {workerPermissionsCurrent} from ' +
        JSON.stringify(moduleUrl) +
        ';process.stdout.write(String(workerPermissionsCurrent(JSON.parse(process.argv[1]),"worker")));',
      JSON.stringify(renewed)
    ],
    { encoding: 'utf8', timeout: 15000 }
  );
  assert.equal(child, 'false');
});

test(
  'Ask worker file reviews reach the HUD and parent until applied or discarded',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { POST: post } = await import('../src/routes/api/changes/[id]/+server.ts');
    const { orchestration } = await import('#lib/server/workflows/tools.ts');
    const repo = join(dir, 'home', 'Review');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'Start'
      ],
      { cwd: repo }
    );
    const flags = { ...access, liveWrites: true };
    await mem.setSetting('access', flags);
    await mem.setSetting('maxConcurrentWorkers', 0);
    const a = await team(t, ['running'], undefined, {
      ...plan,
      posture: 'ask',
      project: { path: repo, baseBranch: 'main' }
    });
    const task = a.rows[0],
      chat = task.child_chat_id!;
    const made = await beginWork(chat, repo, 'head');
    assert.ok(made.ok);
    const s = made.session;
    assert.ok(restrictWorkerSession(chat, s.id));
    const controller = new AbortController();
    t.after(() => controller.abort());
    const worker: Worker = { task, run: a.run, controller, turnSession: s.id };
    workers.set(chat, worker);
    worker.releaseGrant = activateWorkerPermissions(
      s,
      a.run.stages[0].permissions!,
      controller.signal,
      'ask'
    );
    assert.ok(worker.releaseGrant);
    const { projectKey } = await import('#lib/server/folder-defaults.ts');
    await mem.setSetting(projectKey(a.parent), repo);
    const parent = await parentTurn(t, a.parent);
    const turn = openTurn({
      chat,
      agent,
      access: flags,
      now: new Date(),
      firstLine: 1,
      question: 'Build the project',
      signal: controller.signal
    })!;
    t.after(() => closeTurn(turn));
    turn.write!.onChange = () => {};
    for (const action of ['apply', 'discard']) {
      const path = join(s.folder, action === 'apply' ? 'notes.txt' : 'package.json');
      const change = await writeFile(turn, path, '{}');
      assert.ok(change.review, JSON.stringify(change));
      const changes = await import('#lib/server/live/changes.ts');
      if (action === 'apply') {
        changes.wait(turn.write!.set!, {
          kind: 'create',
          path: join(s.folder, 'extra.txt'),
          shown: 'extra.txt',
          root: s.folder,
          base: null,
          baseText: null,
          text: 'More'
        });
      }
      const reviewed = change.review();
      const card = () => permitAsks().find((p) => p.chat === chat && p.tool === 'file-review');
      for (let i = 0; i < 100 && !card(); i++) await delay(10);
      const ask = card();
      assert.ok(ask);
      assert.equal((await a.tasks())[0].status, 'waiting_user');
      assert.equal((await a.current()).status, 'needs_user');
      const status = await orchestration(parent, 'check_workers', { runId: a.id });
      assert.match(JSON.stringify(status), /Review file changes/);
      let set = ask.local!.fileReview!;
      if (action === 'apply') {
        assert.equal(set.items.length, 2);
        assert.equal(set.message, null);
        const result = await post({
          params: { id: set.id },
          request: new Request('http://localhost/', {
            method: 'POST',
            body: JSON.stringify({ apply: set.code, only: [set.items[1].id] })
          })
        } as Parameters<typeof post>[0]);
        assert.ok((await result.json()).ok);
        const next = card()!.local!.fileReview!;
        assert.notEqual(next.code, set.code);
        assert.equal(next.items.length, 1);
        set = next;
      }
      assert.equal(set.items[0].path, path);
      const result = await post({
        params: { id: set.id },
        request: new Request('http://localhost/', {
          method: 'POST',
          body: JSON.stringify({ [action]: set.code })
        })
      } as Parameters<typeof post>[0]);
      assert.ok((await result.json()).ok);
      assert.equal(!!(await reviewed)?.appliedFile, action === 'apply');
      assert.equal(existsSync(path), action === 'apply');
      assert.equal(card(), undefined);
      assert.equal((await a.tasks())[0].status, 'running');
      assert.equal((await a.current()).status, 'running');
    }
  }
);

test(
  'a verified result replays the exact command and page without guessing a script',
  { skip: process.platform !== 'darwin', timeout: 90000 },
  async (t) => {
    const { developerIdentity, folderKey, treeKey } =
      await import('#lib/server/folder-defaults.ts');
    const { controlPreview } = await import('#lib/server/live/result-preview.ts');
    const { workflowResults, previewTarget, resultCopy } =
      await import('#lib/server/workflows/results.ts');
    const { answerPermit } = await import('#lib/server/ai/permits.ts');
    const { portReserved } = await import('#lib/server/live/preview-ports.ts');
    const { verifiedDelivery } = await import('#lib/server/live/preview-delivery.ts');
    const { receipt } = await import('#lib/server/workflows/receipt.ts');
    const { settle } = await import('#lib/server/workflows/runner.ts');
    const { cancelWake } = await import('#lib/server/workflows/wakeups.ts');
    const repo = join(dir, 'home', 'Delivery');
    mkdirSync(join(repo, 'site'), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(
      join(repo, 'site/server.cjs'),
      "const port=Number(process.argv[2]);if(String(port)!==process.env.PORT) process.exit(1);require('node:http').createServer((req,res)=>{res.statusCode=req.url==='/studio'?200:401;res.end('checked app')}).listen(port,'127.0.0.1')"
    );
    writeFileSync(join(repo, 'index.html'), '<!doctype html>');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { dev: 'exit 1' } }));
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=example@example.invalid',
      'commit',
      '-qm',
      'Fixture'
    );
    const folder = crypto.randomUUID();
    await db.query("insert into chat_folders(id,name) values ($1,'Delivery')", [folder]);
    const flags = { ...access, liveWrites: true };
    await mem.setSetting('access', flags);
    await mem.setSetting('maxConcurrentWorkers', 0);
    await mem.setSetting(folderKey(folder), {
      project: '~/Delivery',
      isolated: true,
      developer: { scope: 'folder', identity: developerIdentity(folder, repo), connections: [] }
    });
    const a = await team(
      t,
      ['running'],
      undefined,
      {
        ...plan,
        posture: 'auto_worktree',
        project: { path: repo, baseBranch: 'main' },
        allowLocalPreviews: true
      },
      folder
    );
    const { parent } = a,
      line = crypto.randomUUID(),
      row = a.rows[0],
      task = row.id,
      chat = row.child_chat_id!;
    const made = await beginWork(chat, repo, 'head');
    assert.ok(made.ok, made.ok ? '' : made.message);
    const tree = made.session.worktree!;
    const snapshot = {
      worktreePath: tree.folder,
      branch: tree.branch,
      commit: git('rev-parse', 'HEAD'),
      diffStats: { files: ['index.html', 'site/server.cjs'], binary: [], added: 0, removed: 0 }
    };
    a.run.stages[0].project = repo;
    row.workspace = { ...row.workspace, checkout: tree.folder, integrated: true, snapshot };
    const card = async () => (await workflowResults(parent, line, true))[0]?.copy;
    const controller = new AbortController();
    const worker: Worker = { task: row, run: a.run, controller, turnSession: made.session.id };
    workers.set(chat, worker);
    assert.ok(restrictWorkerSession(chat, made.session.id));
    const release = activateWorkerPermissions(
      made.session,
      a.run.stages[0].permissions!,
      controller.signal,
      'auto'
    );
    assert.ok(release);
    const turn = openTurn({
      chat,
      agent,
      access: flags,
      now: new Date(),
      firstLine: 1,
      question: 'Verify app',
      signal: controller.signal
    })!;
    t.after(async () => {
      controller.abort();
      await stopPreview(made.session.id);
      closeTurn(turn);
      release();
    });
    const verification = {
      ...turn,
      write: {
        ...turn.write!,
        chat,
        session: workerPreviewSession(made.session),
        macCommand: { signal: controller.signal, decision: () => {} }
      }
    };
    const command = 'cd site && node server.cjs {port}';
    const rejected = await manageServer(verification, {
      action: 'start',
      command,
      deliverPath: '/private'
    });
    assert.match(rejected.notes.join(' '), /HTTP 401.*authentication/);
    assert.equal(worker.previewProof, undefined);
    const status = async () =>
      (await manageServer(verification, { action: 'status' })).notes.join(' ');
    assert.match(await status(), /HTTP 401/);
    assert.doesNotMatch(await status(), /private|server.cjs/);
    const verified = await manageServer(verification, {
      action: 'start',
      command,
      deliverPath: '/studio'
    });
    assert.equal(verified.actionOutcome, 'changed', verified.notes.join(' '));
    assert.ok(worker.previewProof);
    const proof = await verifiedDelivery(worker.previewProof, tree, snapshot, row.stage_attempt);
    assert.ok(proof);
    assert.equal(
      await verifiedDelivery(
        worker.previewProof,
        tree,
        { ...snapshot, commit: '0'.repeat(40) },
        row.stage_attempt
      ),
      undefined
    );
    await settle(db, row, receipt('verified'), 'completed', proof);
    cancelWake(a.id, true);
    async function postResult(team: typeof a, message: string) {
      await db.query(
        "update workflow_runs set status='completed',updated_at=now(),stages=$2 where id=$1",
        [team.id, JSON.stringify(team.run.stages)]
      );
      await db.query(
        "insert into workflow_events(id,run_id,kind,payload) values($1,$2,'parent_summary',$3)",
        [message, team.id, JSON.stringify({ state: 'posted' })]
      );
      await db.query(
        "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','Done',$3)",
        [message, parent, JSON.stringify({ runs: [{ id: team.id }] })]
      );
    }
    await postResult(a, line);
    assert.ok((await card())?.preview);
    assert.doesNotMatch(await status(), /Last preview/);
    release();
    assert.ok(!activeWorkerGrant(made.session));
    assert.equal(previewActive(chat), false);
    const { finishWorkerSession } = await import('#lib/server/live/session.ts');
    finishWorkerSession(chat, made.session.id);
    assert.equal((await card())?.starting, false);
    assert.equal((await card())?.control, undefined);
    assert.equal(permitAsks().length, 0);
    assert.equal((await card())?.needsSetup, false);
    assert.equal((await card())?.preview, undefined);
    assert.ok(!JSON.stringify(await card()).includes(command));
    const { POST } = await import('../src/routes/api/chats/[id]/work/+server.ts');
    const click = async (fields: object, id = parent) => {
      const response = await POST({
        params: { id },
        request: new Request('http://localhost/api/chats/' + id + '/work', {
          method: 'POST',
          body: JSON.stringify(fields)
        })
      } as Parameters<typeof POST>[0]);
      return (await response.json()).ok;
    };
    let control: string | undefined;
    let previous: string | undefined;
    const { sessionOf, stopSession } = await import('#lib/server/live/session.ts');
    let editing: string | undefined;
    try {
      for (const button of ['restart', 'sidebar', 'logs', 'all', 'card'] as const) {
        const action = control ? 'restart' : 'preview';
        let ended = false;
        const pending = controlPreview(parent, line, task, action, control).finally(() => {
          ended = true;
        });
        for (let i = 0; i < 300 && !permitAsks().length && !ended; i++) await delay(30);
        const ask = permitAsks()[0];
        if (!ask) assert.fail('No approval: ' + (await pending));
        assert.equal(ask.local?.preview, 'dev-server');
        const address = ask.fields.find((f) => f.name === 'Address')!.value;
        const port = Number(new URL(address).port);
        assert.equal(
          ask.fields.find((f) => f.name === 'Command')!.value,
          command.replace('{port}', String(port))
        );
        assert.ok(portReserved(port));
        assert.ok(answerPermit(ask.id, ask.code, true));
        assert.equal(await pending, 'ready');
        const current = await card();
        assert.ok(current);
        control = current.control;
        assert.equal(current.preview, 'http://127.0.0.1:' + port + '/studio');
        assert.equal(await (await fetch(current.preview)).text(), 'checked app');
        const server = previewRows().find((s) => s.port === port)!;
        assert.equal(server.chat, parent);
        assert.equal(server.session, control);
        const { session, token } = server;
        const stop = { session, port, token, stopPreview: true };
        if (previous) {
          // Even the right owner and port cannot stop a replacement launch.
          assert.equal(await click({ ...stop, token: previous }), false);
          assert.equal(await click({ session, stopPreviews: [previous] }), false);
          assert.equal(await click({ session, previewOutput: previous, action: 'stop' }), false);
        }
        previous = token;
        if (button === 'restart' || button === 'card') continue;
        if (button === 'sidebar') {
          const next = await beginWork(parent, repo, 'head');
          assert.ok(next.ok, next.ok ? '' : next.message);
          editing = next.session.id;
          assert.notEqual(editing, session);
        }
        assert.equal(await click(stop, chat), false);
        assert.equal(await click({ ...stop, session: made.session.id }), false);
        assert.equal(await click({ ...stop, port: port + 1 }), false);
        assert.equal(await click({ session, stop: true }), false);
        assert.equal(await (await fetch(current.preview)).text(), 'checked app');
        const fields =
          button === 'logs'
            ? { session, previewOutput: token, action: 'stop' }
            : button === 'all'
              ? { session, stopPreviews: [token] }
              : stop;
        assert.equal(await click(fields), true);
        assert.equal(sessionOf(parent)?.id, editing);
        assert.equal(await click(fields), false);
        assert.equal((await card())?.preview, undefined);
        await assert.rejects(fetch(current.preview, { signal: AbortSignal.timeout(1500) }));
        control = undefined;
        if (button === 'logs') {
          assert.ok(stopSession(parent));
          editing = undefined;
        }
      }
    } finally {
      if (control)
        assert.equal(await controlPreview(parent, line, task, 'stop', control), 'stopped');
      for (const ask of permitAsks())
        if (ask.chat === parent) answerPermit(ask.id, ask.code, false);
    }
    await db.query('update workflow_tasks set stage_attempt=stage_attempt+1 where id=$1', [task]);
    assert.equal((await card())?.needsSetup, true);
    assert.equal(await controlPreview(parent, line, task, 'preview'), 'unverified');
    assert.equal(permitAsks().length, 0);

    // Set up preview runs in a separate, reviewed assignment. Its verified
    // launch must reach the original card, even after a previous attempt.
    const setup = await team(t, ['running'], parent, a.run.stages[0].envelope!, folder);
    setup.run.stages[0].handoff = {
      choice: { profile: 'test' },
      parentProfile: 'test',
      preview: true,
      shared: { task, folder: tree.folder, branch: tree.branch }
    };
    await db.query('update workflow_runs set stages=$2 where id=$1', [
      setup.id,
      JSON.stringify(setup.run.stages)
    ]);
    const check = setup.rows[0];
    check.workspace = { ...check.workspace, checkout: tree.folder, snapshot };
    await settle(db, check, receipt('verified'), 'completed', {
      ...proof,
      attempt: check.stage_attempt
    });
    cancelWake(setup.id, true);
    await mem.setSetting(treeKey(check.child_chat_id!), tree);
    const setupLine = crypto.randomUUID();
    await postResult(setup, setupLine);
    const original = await card();
    assert.ok(original?.app && !original.needsSetup);
    const [review] = await workflowResults(parent, setupLine);
    assert.equal(review.task, check.id);
    assert.equal(review.copy, undefined);
    assert.deepEqual(review.files, []);
    assert.equal(await resultCopy(parent, setupLine, check.id), undefined);
    assert.equal(await previewTarget(parent, setupLine, check.id), undefined);
    assert.equal(await controlPreview(parent, setupLine, check.id, 'preview'), 'unavailable');
    assert.ok((await previewTarget(parent, line, task))?.recipe);
    assert.equal(permitAsks().length, 0);
  }
);
