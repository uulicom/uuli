import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  linkSync,
  readFileSync,
  writeFileSync,
  renameSync,
  realpathSync,
  existsSync,
  unlinkSync,
  symlinkSync
} from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('orchestration-native-git', { scan: true, tmp: true });
const native = await import('#lib/server/live/worktree.ts');
let afterCommit: (() => void) | undefined;
mock.module('#lib/server/live/worktree.ts', {
  exports: {
    ...native,
    workerGit: async (...args: Parameters<typeof native.workerGit>) => {
      const output = await native.workerGit(...args);
      if (args[1].action === 'commit' && output !== null) afterCommit?.();
      return output;
    }
  }
});
const { memory } = await import('@uuli/memory');
const { provisionWorker, snapshotWorker, mergeBranches } =
  await import('#lib/server/workflows/git-handoff.ts');
const { createChat, deleteChat } = await import('#lib/server/chats.ts');
const { worktreeMissing, reviewRemoval, reviewChatTrees } =
  await import('#lib/server/live/worktree.ts');
const { stopSession } = await import('#lib/server/live/session.ts');

test('Native Git: parallel worker snapshots, forks, conflicts, shared fixes and re-merges stay local', async (t) => {
  if (worktreeMissing() || process.platform === 'win32')
    return t.skip('No sandboxed native Git here');
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  const source = mkdtempSync(join(home, 'Orchard'));
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', source, ...args], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(source, 'notes.txt'), 'base\n');
  writeFileSync(join(source, 'old.txt'), 'rename this\n');
  writeFileSync(join(source, 'remove.txt'), 'delete this\n');
  git('add', '.');
  git('-c', 'user.name=Orchard', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Base');
  const initial = git('rev-parse', 'HEAD');
  const hook = join(source, 'hook-ran');
  for (const name of ['pre-commit', 'post-commit', 'post-merge', 'post-checkout']) {
    writeFileSync(
      join(source, '.git', 'hooks', name),
      '#!/bin/sh\ntouch "' + hook + '"\nexit 1\n',
      { mode: 0o700 }
    );
  }
  const mem = await memory();
  const previous = await mem.getSetting('access');
  t.after(async () => {
    for (const chat of live) stopSession(chat);
    await mem.setSetting('access', previous ?? null);
  });
  const live: string[] = [];
  const access = {
    aiReadsText: true,
    liveReads: true,
    liveWrites: true,
    folders: [],
    sources: {},
    agent: { cli: 'codex' }
  };
  await mem.setSetting('access', access);
  const start = async (
    workerId: string,
    options: Partial<Parameters<typeof provisionWorker>[0]> = {}
  ) => {
    const chat = options.chat ?? (await createChat({})).id;
    live.push(chat);
    return provisionWorker({
      workerId,
      runId: 'fruit',
      chat,
      project: { path: source, baseBranch: 'main' },
      ...options
    });
  };
  await assert.rejects(
    start('a', { project: { path: source, baseBranch: 'refs/heads/main@' + 'a'.repeat(40) } }),
    { code: 'worktree_create_failed' }
  );
  const { resolveWorker } = await import('#lib/server/workflows/spec.ts');
  const { starterAgents } = await import('#lib/server/workflows/builtins.ts');
  const { profile } = await import('./preset-fixture.ts');
  const { initializeEmptyRoot } = await import('#lib/server/projects.ts');
  const empty = mkdtempSync(join(home, 'New project'));
  await initializeEmptyRoot(empty);
  const fresh = await start('first', { project: { path: empty, baseBranch: 'main' } });
  writeFileSync(
    join(fresh.folder, 'package.json'),
    '{"private":true,"scripts":{"test":"node --test"}}'
  );
  const freshSnapshot = await snapshotWorker(fresh);
  assert.deepEqual(freshSnapshot.diffStats.files, ['package.json']);
  assert.ok(!existsSync(join(empty, 'package.json')));
  const roster = starterAgents([{ cli: profile.cli, profileId: profile.id, mode: 'ask' }], 'now');
  const ids = [
    { agentId: 'builtin-builder' },
    { agentId: 'builtin-reviewer' },
    { provider: profile.cli, model: 'gpt-5', reasoning: 'high' }
  ].map((member) => resolveWorker(member, [profile], roster, false).agentId);
  assert.match(ids[2]!, /^inline-/);
  const [a, b, c] = await Promise.all(
    ids.map((member, i) => {
      assert.ok(member);
      return start(member, {
        project: { path: source, baseBranch: ['refs/heads/main@' + initial, initial, 'main'][i] }
      });
    })
  );
  assert.match(a.worktree.branch, /^uuli\/.+\/.+/);
  if (process.platform === 'darwin') assert.match(a.folder, /\.noindex$/);
  writeFileSync(join(a.folder, 'notes.txt'), 'apples\n');
  writeFileSync(join(a.folder, 'package-lock.json'), '{}\n');
  const binary = Buffer.from([0, 128, 255, 18, 44]);
  writeFileSync(join(c.folder, 'icon.png'), binary);
  renameSync(join(a.folder, 'old.txt'), join(a.folder, 'new.txt'));
  unlinkSync(join(a.folder, 'remove.txt'));
  writeFileSync(join(b.folder, 'notes.txt'), 'pears\n');
  const [aa, bb, cc] = await Promise.all([snapshotWorker(a), snapshotWorker(b), snapshotWorker(c)]);
  assert.deepEqual(cc.diffStats.binary, ['icon.png']);
  assert.equal(aa.diffStats.removed, 3);
  assert.equal(aa.diffStats.added, 3);
  assert.equal(git('show', '-s', '--format=%an', aa.commit), 'Uuli Worker');
  const fork = await start('followup', { from: cc });
  assert.equal(fork.worktree.initial, cc.commit);
  assert.deepEqual(readFileSync(join(fork.folder, 'icon.png')), binary);
  const integration = await start('integration', { integrated: true });
  const conflict = await mergeBranches(integration, [cc, aa, bb]);
  assert.deepEqual(conflict.conflictingFiles, ['notes.txt']);
  assert.equal(conflict.merged, false);
  assert.match(readFileSync(join(integration.folder, 'notes.txt'), 'utf8'), /^<<<<<<</);
  const fix = await start('fix', { sharedChat: integration.chat });
  assert.equal(fix.folder, integration.folder);
  await assert.rejects(snapshotWorker(fix), { code: 'git_merge_conflict' });
  writeFileSync(join(fix.folder, 'notes.txt'), 'apples and pears\n');
  const fixed = await snapshotWorker(fix);
  assert.equal(git('show', '-s', '--format=%P', fixed.commit).split(' ').length, 2);
  const reviewer = await start('review', { sharedChat: integration.chat });
  assert.equal(existsSync(join(reviewer.folder, 'followup.txt')), false);
  const { steer, tasksFor } = await import('#lib/server/workflows/runner.ts');
  const { locked } = await import('#lib/server/workflows/store-types.ts');
  const parent = (await createChat({})).id;
  const sql = mem.db;
  const target = { cli: 'codex', profileId: 'primary', mode: 'auto' };
  const envelope = {
    version: 1,
    project: { path: source, baseBranch: 'main' },
    posture: 'auto_worktree' as const,
    allowLocalPreviews: false,
    maxConcurrency: 2,
    approvedProviders: [target]
  };
  const permissions = envelopePermissions(parent, [], envelope);
  await sql.query(
    "insert into workflow_runs(id,parent_chat_id,status,title,stages) values('orchard',$1,'running','Fruit',$2)",
    [parent, JSON.stringify([{ id: 'part', project: source, envelope, permissions }])]
  );
  await sql.query(
    "insert into workflow_tasks(id,run_id,stage_id,child_chat_id,status,title,brief,target,workspace) values('part','orchard','part',$1,'completed','Fruit','Build',$3,$2)",
    [a.chat, JSON.stringify({ checkout: a.folder, snapshot: aa }), JSON.stringify(target)]
  );
  await sql.transaction(async (tx) =>
    steer(
      tx,
      (await locked(tx, 'orchard'))!,
      (await tasksFor(tx, 'orchard'))[0],
      'Add the missing follow-up file.'
    )
  );
  const [queued] = await tasksFor(sql, 'orchard');
  assert.equal(queued.status, 'queued');
  assert.equal(queued.brief, 'Add the missing follow-up file.');
  assert.equal(queued.child_chat_id, a.chat);
  const builder = await start(ids[0]!, { chat: queued.child_chat_id! });
  assert.equal(builder.folder, a.folder);
  writeFileSync(join(builder.folder, 'followup.txt'), 'fresh\n');
  writeFileSync(join(builder.folder, 'index.html'), '<link rel="stylesheet" href="/theme.css">');
  writeFileSync(join(builder.folder, 'theme.css'), 'body { color: green }');
  const revision = await snapshotWorker(builder);
  const again = await start('next-integration', { sharedChat: integration.chat });
  assert.equal(again.folder, integration.folder);
  assert.equal(again.worktree.branch, integration.worktree.branch);
  assert.equal(revision.baseCommit, initial);
  assert.equal(revision.dirty, false);
  await assert.rejects(mergeBranches(again, [aa, bb, cc]), { code: 'worker_busy' });
  const merged = await mergeBranches(again, [revision, bb, cc]);
  assert.equal(merged.merged, true);
  assert.equal(readFileSync(join(integration.folder, 'notes.txt'), 'utf8'), 'apples and pears\n');
  assert.equal(readFileSync(join(integration.folder, 'followup.txt'), 'utf8'), 'fresh\n');
  assert.deepEqual(readFileSync(join(integration.folder, 'icon.png')), binary);
  assert.ok(!existsSync(join(integration.folder, 'remove.txt')));
  assert.ok(existsSync(join(integration.folder, 'new.txt')));
  assert.equal(git('rev-parse', 'HEAD'), initial);
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(!existsSync(hook));
  // The parent result must pick the reviewed integrated app, never a runnable subset.
  const { workflowResults, previewTarget, shareableCheckout } =
    await import('#lib/server/workflows/results.ts');
  const reviewed = await snapshotWorker(reviewer);
  assert.equal(reviewed.commit, merged.commit);
  const rows = [
    { id: 'combined', chat: integration.chat, data: merged },
    { id: 'part', chat: builder.chat, data: revision },
    { id: 'review', chat: reviewer.chat, data: reviewed }
  ];
  await sql.query(
    "update workflow_runs set stages=$2,status='completed' where id='orchard' and parent_chat_id=$1",
    [
      parent,
      JSON.stringify(rows.map(({ id }) => ({ id, project: source, integrate: id === 'combined' })))
    ]
  );
  for (const { id, chat, data } of rows) {
    await sql.query("update chats set context='handoff:'||$1 where id=$2", [parent, chat]);
    await sql.query(
      "insert into workflow_tasks(id,run_id,stage_id,child_chat_id,status,title,brief,target,workspace,receipt,finished_at) values($1,'orchard',$1,$2,'completed',$1,$1,'{}',$3,$4,now()) on conflict(id) do update set status='completed',workspace=excluded.workspace,receipt=excluded.receipt,finished_at=now()",
      [
        id,
        chat,
        JSON.stringify({
          snapshot: data,
          checkout: data.worktreePath,
          integrated: id === 'combined'
        }),
        JSON.stringify({ branch: data.branch, changedFiles: [] })
      ]
    );
  }
  // PGlite can stamp consecutive tasks at the same instant. Review still follows merge.
  await sql.query(
    "update workflow_tasks set finished_at=now(),created_at=now() where run_id='orchard'"
  );
  await sql.query(
    "insert into workflow_events(id,run_id,kind,payload) values('fruit-summary','orchard','parent_summary',$1)",
    [JSON.stringify({ state: 'posted' })]
  );
  await sql.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values('fruit-summary',$1,'uuli','Done',$2)",
    [parent, JSON.stringify({ runs: [{ id: 'orchard' }] })]
  );
  assert.deepEqual(
    (await workflowResults(parent, 'fruit-summary')).filter((r) => r.copy?.app).map((r) => r.task),
    ['review']
  );
  assert.equal((await shareableCheckout(parent, 'review', source))?.folder, integration.folder);
  assert.equal((await previewTarget(parent, 'fruit-summary', 'review'))?.commit, merged.commit);
  assert.equal(await previewTarget(parent, 'fruit-summary', 'part'), undefined);
  assert.equal(await previewTarget(parent, 'fruit-summary', 'combined'), undefined);
  // Explicit troubleshooting may re-use this approved result, but other teams cannot.
  const helper = (await createChat({ context: 'handoff:' + parent })).id;
  const help = () =>
    start('troubleshoot', { runId: 'preview', chat: helper, sharedChat: reviewer.chat });
  await assert.rejects(help(), { code: 'permission_denied' });
  const handoff = {
    preview: true,
    shared: { task: 'review', folder: integration.folder, branch: merged.branch }
  };
  await sql.query(
    "insert into workflow_runs(id,parent_chat_id,status,title,stages) values('preview',$1,'running','Troubleshoot',$2)",
    [parent, JSON.stringify([{ id: 'troubleshoot', previewChat: reviewer.chat, handoff }])]
  );
  await sql.query(
    "insert into workflow_tasks(id,run_id,stage_id,child_chat_id,status,title,brief,target,workspace) values('troubleshoot','preview','troubleshoot',$1,'running','Preview','Check','{}','{}')",
    [helper]
  );
  assert.equal((await help()).folder, integration.folder);
  await sql.query("update workflow_runs set status='completed' where id='preview'");
  await sql.query("update workflow_tasks set status='completed' where id='troubleshoot'");
  writeFileSync(join(integration.folder, 'theme.css'), 'later unreviewed edits');
  assert.equal(await previewTarget(parent, 'fruit-summary', 'review'), undefined);
  writeFileSync(join(a.folder, '.env'), 'DEMO=true');
  const protectedFile = await snapshotWorker(a);
  assert.equal(protectedFile.skipped?.length, 1);
  assert.ok(!protectedFile.diffStats.files.includes('.env'));
  unlinkSync(join(a.folder, '.env'));
  symlinkSync(join(source, 'notes.txt'), join(a.folder, 'linked'));
  const linkedFile = await snapshotWorker(a);
  assert.equal(linkedFile.skipped?.length, 1);
  assert.ok(!linkedFile.diffStats.files.includes('linked'));
  unlinkSync(join(a.folder, 'linked'));
  // The sandbox must never follow a redirected Git object directory.
  const objects = join(source, '.git', 'objects');
  const moved = join(source, '.git', 'saved-objects');
  renameSync(objects, moved);
  try {
    symlinkSync(moved, objects, 'dir');
    await assert.rejects(snapshotWorker(a), { code: 'worktree_create_failed' });
  } finally {
    unlinkSync(objects);
    renameSync(moved, objects);
  }
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(snapshotWorker(a), { code: 'private_mode' });
  await mem.setSetting('access', access);
  stopSession(fork.chat);
  assert.ok('token' in (await reviewRemoval({ ...fork, id: null })));
  const shared = [integration.chat, fix.chat, reviewer.chat, helper, again.chat];
  for (const chat of shared) stopSession(chat);
  assert.ok('reason' in (await reviewRemoval({ ...integration, id: null })));
  const group = await reviewChatTrees(shared, () => false);
  assert.equal(group.length, 1);
  assert.ok('token' in group[0]);
  assert.equal(group[0].chats.length, 5);
});

const { archiveChats } = await import('#lib/server/chat-folders.ts');
const { activateWorkerPermissions, envelopePermissions } =
  await import('#lib/server/live/worker-grants.ts');
const { POST } = await import('../src/routes/api/chats/bulk/+server.ts');

async function review(parent: string, operation: 'Archive' | 'Delete') {
  const request = new Request('http://localhost/api/chats/bulk', {
    method: 'POST',
    body: JSON.stringify({ action: 'review-trees', ids: [parent], operation })
  });
  return (await POST({ request } as Parameters<typeof POST>[0])).json();
}

test('Native Git: a worker checkout stays intact until a fresh cleanup review, even when the parent is archived', async (t) => {
  const { worktreeMissing, cleanChatTree } = await import('#lib/server/live/worktree.ts');
  if (worktreeMissing() || process.platform === 'win32')
    return t.skip('No sandboxed native Git here');
  const { provisionWorker } = await import('#lib/server/workflows/git-handoff.ts');
  const { sessionOf, stopSession } = await import('#lib/server/live/session.ts');
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  const source = mkdtempSync(join(home, 'Inventory'));
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', source, ...args], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    }).trim();
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.name=Inventory',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'Base',
    '--allow-empty'
  );
  const mem = await memory();
  const prior = await mem.getSetting('access');
  const parent = (await createChat({})).id;
  const chat = (await createChat({ context: 'handoff:' + parent })).id;
  t.after(async () => {
    stopSession(chat);
    await mem.setSetting('access', prior ?? null);
  });
  await mem.setSetting('access', {
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    agent: { cli: 'codex' },
    sources: {},
    folders: []
  });
  const project = { path: source, baseBranch: 'main' };
  const s = await provisionWorker({ chat, runId: randomUUID(), workerId: randomUUID(), project });
  const p = envelopePermissions(parent, [], {
    version: 1,
    project,
    posture: 'auto_worktree',
    allowLocalPreviews: false,
    maxConcurrency: 2,
    approvedProviders: [{ cli: 'codex', profileId: 'primary' }]
  });
  const release = activateWorkerPermissions(s, p, new AbortController().signal, 'auto');
  assert.ok(release);
  t.after(release);
  const file = join(s.folder, 'local.txt');
  writeFileSync(file, 'unsaved');
  const before = await review(parent, 'Archive');
  assert.equal(before.workers, 1);
  assert.equal(before.trees.length, 1);
  assert.equal(before.trees[0].dirty, true);
  await archiveChats([parent]);
  assert.equal(sessionOf(chat), null);
  assert.equal(readFileSync(file, 'utf8'), 'unsaved');
  const kept = await review(parent, 'Delete');
  const tree = kept.trees[0];
  assert.ok(tree.dirty && tree.deleteToken);
  writeFileSync(file, 'new local work');
  assert.equal(
    (await cleanChatTree([chat], tree.name, 'permanent', tree.deleteToken, () => false)).ok,
    false
  );
  assert.equal(readFileSync(file, 'utf8'), 'new local work');
  const latest = (await review(parent, 'Delete')).trees[0];
  assert.ok(
    (await cleanChatTree([chat], latest.name, 'permanent', latest.deleteToken, () => false)).ok
  );
  assert.ok(!existsSync(s.folder));
  assert.equal(git('rev-parse', s.worktree.branch), git('rev-parse', 'HEAD'));
  await deleteChat(parent);
});

for (const scenario of [
  'staged changes',
  'preview writes',
  'packed branch',
  'caches',
  'many paths',
  'tracked link'
]) {
  test('Native Git snapshot with ' + scenario, async (t) => {
    if (worktreeMissing() || process.platform === 'win32') return t.skip('Needs native Git');
    const home = realpathSync(process.env.UULI_SCAN_HOME!);
    const source = mkdtempSync(join(home, 'Seed'));
    const git = (...args: string[]) =>
      execFileSync('/usr/bin/git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(source, 'a'), 'one');
    writeFileSync(join(source, 'b'), 'two');
    if (scenario === 'tracked link') symlinkSync('a', join(source, 'current'));
    git('add', '.');
    git(
      '-c',
      'user.name=Garden',
      '-c',
      'user.email=sample@example.invalid',
      'commit',
      '-qm',
      'Base'
    );
    const mem = await memory();
    await mem.setSetting('access', {
      aiReadsText: true,
      liveReads: true,
      liveWrites: true,
      folders: [],
      sources: {},
      agent: { cli: 'codex' }
    });
    const chat = (await createChat({})).id;
    const session = await provisionWorker({
      chat,
      runId: randomUUID(),
      workerId: randomUUID(),
      project: { path: source, baseBranch: 'main' }
    });
    t.after(() => {
      stopSession(chat);
    });
    const path = (name: string) => join(session.folder, name);
    writeFileSync(path('a'), 'updated');
    if (scenario === 'staged changes') {
      writeFileSync(path('new'), 'added');
      unlinkSync(path('b'));
      git('-C', session.folder, 'add', '-A');
      writeFileSync(path('a'), 'latest');
      const snap = await snapshotWorker(session);
      assert.deepEqual(snap.diffStats.files, ['a', 'b', 'new']);
      assert.equal(git('show', snap.commit + ':a'), 'latest');
      assert.equal(snap.dirty, false);
      writeFileSync(path('a'), 'discarded');
      git('-C', session.folder, 'add', 'a');
      writeFileSync(path('a'), 'latest');
      assert.equal((await snapshotWorker(session)).commit, snap.commit);
      writeFileSync(path('private.pem'), 'fixture');
      git('-C', session.folder, 'add', 'private.pem');
      await assert.rejects(snapshotWorker(session), { code: 'permission_denied' });
      assert.equal(git('-C', session.folder, 'rev-parse', 'HEAD'), snap.commit);
    } else if (scenario === 'preview writes') {
      writeFileSync(path('bad\nname'), 'ignored');
      let commits = 0;
      afterCommit = () => {
        if (++commits === 1) {
          writeFileSync(path('stamp'), 'cache');
          writeFileSync(path('a'), 'final');
        }
      };
      t.after(() => {
        afterCommit = undefined;
      });
      const snap = await snapshotWorker(session);
      assert.equal(commits, 2);
      assert.equal(snap.dirty, true);
      assert.equal(snap.skipped?.length, 2);
      assert.deepEqual(snap.diffStats.files, ['a']);
      assert.equal(git('show', snap.commit + ':a'), 'final');
    } else if (scenario === 'packed branch') {
      git('pack-refs', '--all', '--prune');
      assert.ok(!existsSync(join(source, '.git', 'refs', 'heads', session.worktree.branch)));
      const snap = await snapshotWorker(session);
      assert.equal(git('show', snap.commit + ':a'), 'updated');
      assert.equal(git('show', 'main:a'), 'one');
    } else if (scenario === 'caches') {
      mkdirSync(path('node_modules/.bin'), { recursive: true });
      symlinkSync('../../a', path('node_modules/.bin/tool'));
      mkdirSync(path('target/.uuli-cargo'), { recursive: true });
      writeFileSync(path('target/.uuli-cargo/data'), 'cache');
      linkSync(path('target/.uuli-cargo/data'), path('target/.uuli-cargo/cached.bin'));
      linkSync(path('target/.uuli-cargo/data'), path('other'));
      writeFileSync(path('private.pem'), 'fixture');
      const snap = await snapshotWorker(session);
      assert.ok(snap.skipped?.length);
      assert.deepEqual(snap.diffStats.files, ['a']);
      assert.equal(git('show', snap.commit + ':a'), 'updated');
      assert.equal((await snapshotWorker(session)).commit, snap.commit);
    } else if (scenario === 'many paths') {
      for (let i = 0; i < 1500; i++) writeFileSync(path('sample' + i + 'x'.repeat(180)), 'data');
      assert.equal((await snapshotWorker(session)).diffStats.files.length, 1501);
    } else {
      unlinkSync(path('current'));
      symlinkSync('b', path('current'));
      const snap = await snapshotWorker(session);
      assert.equal(git('show', snap.commit + ':current'), 'b');
      unlinkSync(path('current'));
      symlinkSync(join(source, 'a'), path('current'));
      await assert.rejects(snapshotWorker(session), { code: 'permission_denied' });
    }
  });
}
