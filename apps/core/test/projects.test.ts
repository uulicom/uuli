import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
import { basename, delimiter, dirname, join } from 'node:path';
import { existsSync, mkdirSync, realpathSync, writeFileSync, symlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ownAxes } from './fake-embed.ts';
import {
  handoffName,
  matchesProject,
  projectPath,
  projectSlug
} from '../src/lib/chats/projects.ts';
import { suggestedDraft, stepCaption } from '../src/lib/permits/build-review.ts';
import { reviewSelection } from '../src/lib/server/workflows/chain-schema.ts';
const root = useThrowawayHome('projects', { scan: true, closeMemory: true });
const home = join(root, 'home');
const { memory } = await import('@uuli/memory');
const { changeProject, library, registeredProject } = await import('#lib/server/projects.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { folderKey, projectKey, treeKey } = await import('#lib/server/folder-defaults.ts');
const mem = await memory();
test('project names describe the goal and fall back to a visible topic, not run labels', () => {
  const label = 'WX-1 · Neon → Astra → Opus';
  const topic = 'Can you build a multi-agent orchestration test?';
  assert.equal(handoffName('Model comparison', topic), 'Model comparison');
  assert.equal(handoffName(label, topic), 'Multi-agent orchestration test');
  assert.equal(handoffName(undefined, topic), 'Multi-agent orchestration test');
  assert.equal(handoffName(label, 'Private chat, 23 Dec'), 'Team project');
  assert.equal(handoffName('Run 3', 'New chat'), 'Team project');
});
test('only one clearly matching, current version is suggested for the working copy', () => {
  const draft = {
    id: 'first',
    name: 'Garden planner',
    line: 'message',
    file: 'index.html',
    version: 1,
    current: true
  };
  const older = { ...draft, id: 'second', version: 2, current: false };
  const other = { ...draft, id: 'other', name: 'Plant calendar.svg' };
  const versions = [older, draft, other];
  assert.equal(suggestedDraft(versions, 'Garden planner'), draft);
  assert.equal(suggestedDraft(versions, 'Query', 'Update the plant calendar.'), other);
  assert.equal(suggestedDraft(versions, 'Garden'), undefined);
  assert.equal(suggestedDraft(versions, 'Garden planner', 'Update plant calendar'), undefined);
  assert.equal(suggestedDraft([older], 'Garden planner'), undefined);
  assert.equal(suggestedDraft([{ ...draft, name: 'Web page' }], 'Web page'), undefined);
  assert.equal(stepCaption('plan', 'review'), 'Review only');
  assert.equal(stepCaption('plan', 'plan'), 'Plan');
  assert.equal(stepCaption('ask', 'build'), 'Build');
  assert.equal(stepCaption('auto', 'build'), '🚀 Auto');
});
test('a retired file build card cannot start a direct or plain chat', () => {
  const batch = {
    provider: 'Codex',
    tasks: [{ title: 'Garden', brief: 'Build a planner.' }],
    developer: 'direct' as const,
    requiresCopy: true
  };
  const choice = { selected: [0], worktrees: false, autoSave: false, commands: false };
  assert.equal(reviewSelection(batch, choice), undefined);
  assert.equal(reviewSelection(batch, { ...choice, developer: true }), undefined);
  assert.equal(
    reviewSelection(
      { ...batch, tasks: [{ ...batch.tasks[0], preview: true }] },
      { ...choice, developer: true }
    ),
    undefined
  );
});
test('folder defaults, chat overrides and private titles use the same library', async () => {
  assert.equal(projectSlug('../Apple / Pear'), 'apple-pear');
  assert.ok(matchesProject('path one', 'One', '~/Path'));
  const { id } = await changeProject({ action: 'create', name: 'Green orchard' });
  assert.ok(id);
  const project = '~/Uuli/Projects/green-orchard';
  assert.equal(await registeredProject(project), true);
  await assert.rejects(changeProject({ action: 'create', name: 'Green orchard' }), { status: 409 });
  assert.equal((await changeProject({ action: 'import', paths: [project] })).id, id);
  await changeProject({ action: 'edit', id, pinned: true, name: 'Fruit' });
  const f = (await createFolder('Garden'))!;
  await changeProject({ action: 'folder', folder: f.id, id });
  const chat = await createChat({ folder: f.id, title: 'Pear notes' });
  assert.equal(await mem.getSetting(projectKey(chat.id)), project);
  const loose = await createChat({ title: 'Private note' });
  await mem.db.query('update chats set title_private=true where id=$1', [loose.id]);
  await changeProject({ action: 'link', chat: loose.id, id });
  const { searchChats } = await import('#lib/server/chat-search.ts');
  await createChat({ title: 'Pear outside' });
  assert.deepEqual(await searchChats('pear', id), [{ id: chat.id }]);
  assert.deepEqual(await searchChats('pear', 'all'), [{ id: chat.id }]);
  assert.deepEqual(await searchChats('pear', 'other'), []);
  const result = await library();
  assert.equal(result.projects.length, 1);
  assert.equal(result.projects[0].pinned, true);
  assert.equal(result.projects[0].name, 'Fruit');
  assert.equal(result.defaults[f.id], id);
  assert.equal(result.chats.length, 2);
  assert.match(result.chats.find((c) => c.id === loose.id)!.title, /^Private chat/);
  assert.equal(result.chats.find((c) => c.id === loose.id)!.folder_id, null);
  await mem.setSetting(treeKey(loose.id), { folder: 'locked' });
  await assert.rejects(changeProject({ action: 'link', chat: loose.id, id: null }), {
    status: 409
  });
  await changeProject({ action: 'link', chat: chat.id, id: null });
  assert.equal((await library()).chats.length, 1);
  assert.equal((await mem.getSetting<{ project: string }>(folderKey(f.id)))?.project, project);
});
test('linking and unlinking preserve the chat choice but never transfer checkout approval', async () => {
  const { chatChoiceKey } = await import('#lib/server/chat-models.ts');
  const { offer, offersOf } = await import('#lib/server/live/session.ts');
  const first = await changeProject({ action: 'create', name: 'First grove' });
  const second = await changeProject({ action: 'create', name: 'Second grove' });
  for (const mode of ['auto', 'approve', 'edits', 'ask', 'plan']) {
    const { id: chat } = await createChat({});
    const key = chatChoiceKey(chat);
    const choice = { profile: 'a'.repeat(32), mode, override: { model: 'model', effort: 'low' } };
    await mem.setSetting(key, choice);
    await changeProject({ action: 'link', chat, id: first.id! });
    assert.deepEqual(await mem.getSetting(key), choice);
    for (const id of [second.id!, null]) {
      const autoProject = await mem.getSetting(projectKey(chat));
      assert.ok(autoProject);
      offer(chat, 'earlier');
      await mem.setSetting(key, { ...choice, autoProject });
      await changeProject({ action: 'link', chat, id });
      assert.deepEqual(offersOf(chat), []);
      assert.deepEqual(await mem.getSetting(key), choice);
    }
    assert.ok(!(await mem.getSetting(projectKey(chat))));
  }
});
test(
  'creation never follows a link to an existing project',
  { skip: process.platform === 'win32' },
  async () => {
    symlinkSync(home, join(home, 'Uuli', 'Projects', 'linked'));
    await assert.rejects(changeProject({ action: 'create', name: 'Linked' }), { status: 409 });
  }
);
test(
  'project approval respects platform support for isolated named and inline workers',
  { timeout: 180_000 },
  async (t) => {
    const { workflowUsage } = await import('#lib/server/ai/ledger.ts');
    const { sessionOf } = await import('#lib/server/live/session.ts');
    const { cleanChatTree, reviewChatTrees } = await import('#lib/server/live/worktree.ts');
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    const { fakeCli } = await import('./fake-cli.ts');
    const { cancelParentWakes } = await import('#lib/server/workflows/wakeups.ts');
    const { orchestration } = await import('#lib/server/workflows/tools.ts');
    const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
    const { permitAsks, removeHandoff } = await import('#lib/server/ai/permits.ts');
    const { restoreHandoffs, answerHandoff } = await import('#lib/server/workflows/proposals.ts');
    const models = await import('@uuli/models');
    models.useEmbedder(ownAxes());
    models.useReactor(async () => null);
    const agent = { cli: 'codex' as const, profileDir: join(home, '.codex') };
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex'), '', {
      mode: 0o700
    });
    mkdirSync(agent.profileDir, { mode: 0o700 });
    writeFileSync(join(agent.profileDir, 'config.toml'), '');
    writeFileSync(
      join(agent.profileDir, 'models_cache.json'),
      JSON.stringify({
        models: [
          { slug: 'gpt-5.4', visibility: 'list', supported_reasoning_levels: [{ effort: 'xhigh' }] }
        ]
      })
    );
    const prior = process.env.PATH;
    process.env.PATH = bin + delimiter + prior;
    const access = {
      agent,
      aiReadsText: true,
      sources: {},
      folders: [],
      liveReads: true,
      liveWrites: true
    };
    await mem.setSetting('access', access);
    const { id: parent } = await createChat({ title: 'Plan the garden' });
    const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
    const profile = idOf(agent);
    await mem.setSetting(chatChoiceKey(parent), { profile, mode: 'ask' });
    const { id } = await changeProject({ action: 'create', name: 'Orchard labels' });
    assert.ok(id);
    await changeProject({ action: 'link', chat: parent, id });
    const line = crypto.randomUUID();
    await mem.db.query(
      "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Plan then build')",
      [line, parent]
    );
    function parentTurn(chat: string, line: string) {
      const live = openTurn({ agent, chat, access, firstLine: 1, now: new Date() })!;
      Object.assign(live, { list: { chat, line }, canStartChats: true });
      return live;
    }
    let turn = parentTurn(parent, line);
    const calls = new Map<
      string,
      { provider: string; model?: string; effort?: string; folder: string }
    >();
    const worktrees = join(realpathSync(home), 'Uuli Worktrees');
    // Only the provider is simulated. Git, the project, approvals and child sessions are real.
    useCliRunner(
      fakeCli((run) => {
        const usage = workflowUsage.getStore();
        if (usage?.taskId && usage.chatId) {
          const session = sessionOf(usage.chatId);
          assert.ok(session?.worktree);
          const folder = session.folder;
          assert.equal(dirname(realpathSync(folder)), worktrees);
          calls.set(usage.chatId, {
            provider: run.cli,
            model: run.chatInput?.model,
            effort: run.chatInput?.effort,
            folder
          });
          if (run.input.includes('Build it')) {
            writeFileSync(join(folder, 'tree labels.txt'), 'Apple', { flag: 'wx' });
          }
        }
        return { text: 'Ready.' };
      }).runner
    );
    t.after(() => {
      cancelParentWakes([parent]);
      closeTurn(turn);
      process.env.PATH = prior;
      useCliRunner(null);
      models.useEmbedder(null);
      models.useReactor(null);
    });
    const read = () => permitAsks().find((a) => a.chat === parent)!;
    const spawn = (who: string | { provider: string; model: string; reasoning: string }) =>
      orchestration(turn, 'spawn_worker', { who, task: 'Build it', mode: 'ask' });
    const result = await spawn('builtin-builder');
    const spec = { provider: 'codex', model: 'gpt-5.4', reasoning: 'xhigh' };
    if (process.platform === 'win32') {
      // Windows supports individual worktrees, but team Git is unavailable.
      for (const denied of [result, await spawn(spec)]) {
        assert.ok(denied.refused, JSON.stringify(denied));
        assert.match(JSON.stringify(denied), /worktree_create_failed/);
      }
      closeTurn(turn);
      assert.equal(read(), undefined);
      assert.equal(calls.size, 0);
      const runs = await mem.db.query('select id from workflow_runs where parent_chat_id=$1', [
        parent
      ]);
      assert.equal(runs.rows.length, 0);
      return;
    }
    assert.ok(result.waiting, JSON.stringify(result));
    assert.equal(read(), undefined);
    const next = await spawn(spec);
    assert.equal(read(), undefined);
    closeTurn(turn);
    const card = read();
    assert.ok(card?.chats?.envelope, JSON.stringify(next));
    assert.deepEqual(card.chats.envelope.project, {
      path: '~/Uuli/Projects/orchard-labels',
      baseBranch: 'main'
    });
    assert.equal(card.chats.envelope.posture, 'ask');
    assert.deepEqual(card.chats.envelope.approvedProviders, [{ cli: 'codex', profileId: profile }]);
    assert.equal(card.chats?.tasks.length, 2, JSON.stringify(next));
    assert.equal(card.chats.tasks[0].agentId, 'builtin-builder');
    assert.match(card.chats.tasks[1].agentId!, /^inline-/);
    assert.equal(permitAsks().filter((a) => a.chat === parent).length, 1);
    assert.equal(
      await answerHandoff(card.id, card.code, true, {
        selected: [0],
        envelope: card.chats.envelope
      }),
      false
    );
    removeHandoff(card.id);
    await restoreHandoffs();
    const ready = read();
    assert.ok(ready?.chats?.envelope);
    const choice = { selected: [0, 1], envelope: ready.chats.envelope };
    assert.equal(await answerHandoff(ready.id, card.code, true, choice), false);
    assert.equal(
      await answerHandoff(ready.id, ready.code, true, { ...choice, selected: [1] }),
      false
    );
    assert.equal(
      await answerHandoff(ready.id, ready.code, true, {
        ...choice,
        envelope: { ...choice.envelope, posture: 'auto_worktree' }
      }),
      'stale'
    );
    assert.equal(await answerHandoff(ready.id, ready.code, true, choice), 'started');
    assert.equal(await answerHandoff(ready.id, ready.code, true, choice), false);
    const readTasks = async (chat = parent) =>
      (
        await mem.db.query<{
          status: string;
          receipt: unknown;
          child: string;
          run: string;
          agent: string;
          workspace: { snapshot?: { branch: string } };
        }>(
          `select t.status,t.receipt,t.child_chat_id as child,t.run_id as run,
             t.agent_id as agent,t.workspace
           from workflow_tasks t join workflow_runs r on t.run_id=r.id
           where r.parent_chat_id=$1 order by t.run_id,t.stage_id`,
          [chat]
        )
      ).rows;
    let tasks = await readTasks();
    for (let i = 0; i < 400 && tasks.some((t) => ['running', 'queued'].includes(t.status)); i++) {
      await delay(50);
      tasks = await readTasks();
    }
    assert.deepEqual(
      tasks.map((t) => t.status),
      Array(2).fill('completed'),
      JSON.stringify(tasks)
    );
    const children = tasks.map((t) => t.child);
    const folders = new Set<string>();
    const project = join(home, 'Uuli', 'Projects', 'orchard-labels');
    assert.equal(existsSync(join(project, 'tree labels.txt')), false);
    assert.equal(calls.size, 2);

    assert.equal(tasks[0].run, tasks[1].run);
    assert.equal(tasks.filter((t) => t.agent.startsWith('inline-')).length, 1);
    assert.ok(tasks.some((t) => t.agent === 'builtin-builder'));
    for (const row of tasks) {
      const selected = await mem.getSetting<{ profile: string; mode: string }>(
        chatChoiceKey(row.child)
      );
      assert.equal(selected?.profile, profile);
      assert.equal(selected.mode, 'ask');
      const call = calls.get(row.child)!;
      assert.equal(call.provider, 'codex');
      assert.ok(row.workspace.snapshot?.branch, JSON.stringify(row.workspace));
      assert.ok(existsSync(join(call.folder, 'tree labels.txt')));
      folders.add(call.folder);
      if (row.agent.startsWith('inline-')) {
        assert.equal(call.model, spec.model);
        assert.equal(call.effort, spec.reasoning);
      }
    }
    assert.equal(folders.size, 2);
    turn = parentTurn(parent, line);
    const finish = await orchestration(turn, 'control_workers', {
      runId: tasks[0].run,
      action: 'finish_run',
      summary: 'Both versions are ready.'
    });
    assert.ok(!finish.refused, JSON.stringify(finish));
    const reviews = await reviewChatTrees(children, () => false);
    assert.equal(reviews.length, 2);
    for (const review of reviews) {
      assert.ok('deleteToken' in review, JSON.stringify(review));
      assert.equal(review.chats.length, 1);
      assert.equal(review.dirty, false);
      assert.ok([...folders].some((folder) => basename(folder) === review.name));
      const file = join(worktrees, review.name, 'tree labels.txt');
      writeFileSync(file, 'Apple and pear');
      const remove = (token: string) =>
        cleanChatTree(review.chats, review.name, 'permanent', token, () => false);
      assert.equal((await remove(review.deleteToken)).ok, false);
      assert.equal(existsSync(file), true);
      const [fresh] = await reviewChatTrees(review.chats, () => false);
      assert.ok('deleteToken' in fresh, JSON.stringify(fresh));
      const removed = await remove(fresh.deleteToken);
      assert.ok(removed.ok, JSON.stringify(removed));
      assert.equal(existsSync(join(worktrees, review.name)), false);
    }
    assert.equal(existsSync(join(project, '.git', 'HEAD')), true);

    for (const kind of ['empty', 'draft', 'existing'] as const) {
      await t.test(
        'one approval links a project and launches a real isolated copy · ' + kind,
        async () => {
          const { id: chat } = await createChat({ title: 'Garden notes' });
          const source = crypto.randomUUID();
          await mem.db.query(
            "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Build it')",
            [source, chat]
          );
          let homeTurn = parentTurn(chat, source);
          try {
            const name = 'Garden ' + kind;
            const result = await orchestration(homeTurn, 'spawn_worker', {
              who: 'builtin-builder',
              task: 'Build it',
              projectName: name
            });
            closeTurn(homeTurn);
            const pending = permitAsks().find((a) => a.chat === chat)!;
            assert.ok(pending?.chats?.envelope, JSON.stringify(result));
            assert.ok(pending.chats.offerProject);
            assert.equal(pending.chats.projectName, name);
            assert.equal(pending.chats.envelope.project, undefined);
            assert.equal(await mem.getSetting(projectKey(chat)), null);
            const { GET } = await import('../src/routes/api/projects/+server.ts');
            const { POST } = await import('../src/routes/api/permits/[id]/+server.ts');
            let draft;
            if (kind === 'draft') {
              await mem.db.query(
                "insert into chat_messages(id,chat_id,role,text) values($1,$2,'uuli',$3)",
                [
                  crypto.randomUUID(),
                  chat,
                  '```html\n<!doctype html><html><head><title>Garden</title></head><body>Garden</body></html>\n```'
                ]
              );
              const { creations } = await import('#lib/server/creations.ts');
              draft = (await creations(chat))[0].id;
            }
            const choice =
              kind === 'existing'
                ? {
                    id,
                    ...(await (
                      await GET({ url: new URL('http://localhost/api/projects?review=' + id) })
                    ).json())
                  }
                : { name, draft };
            const path = kind === 'existing' ? projectPath('Orchard labels') : projectPath(name);
            const envelope = {
              ...pending.chats.envelope,
              posture: 'ask',
              project: { path, baseBranch: 'main' },
              allowLocalPreviews: true
            };
            const selection = {
              selected: [0],
              worktrees: true,
              commands: false,
              autoSave: false,
              envelope
            };
            assert.equal(await answerHandoff(pending.id, 'stale', true, selection, choice), false);
            for (const patch of [
              { project: { path: projectPath('Wrong folder'), baseBranch: 'main' } },
              { project: { path, baseBranch: 'HEAD' } },
              { posture: 'auto_worktree' },
              { approvedProviders: [{ cli: 'codex', profileId: 'unreviewed' }] }
            ]) {
              await assert.rejects(
                answerHandoff(
                  pending.id,
                  pending.code,
                  true,
                  { ...selection, envelope: { ...envelope, ...patch } },
                  choice
                ),
                { status: 409 }
              );
              assert.equal(await mem.getSetting(projectKey(chat)), null);
              if (kind !== 'existing') assert.equal(existsSync(join(home, path.slice(2))), false);
            }
            if (kind === 'existing')
              await assert.rejects(
                answerHandoff(pending.id, pending.code, true, selection, { id, base: 'head' }),
                { status: 409 }
              );
            else
              await assert.rejects(
                answerHandoff(pending.id, pending.code, true, selection, {
                  name,
                  draft: '0'.repeat(64)
                })
              );
            assert.equal(await mem.getSetting(projectKey(chat)), null);
            assert.deepEqual(await readTasks(chat), []);
            const response = await POST({
              params: { id: pending.id },
              request: new Request('http://localhost/api/permits/' + pending.id, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  allow: true,
                  code: pending.code,
                  selection,
                  project: choice
                })
              })
            } as Parameters<typeof POST>[0]);
            assert.equal((await response.json()).outcome, 'started');
            assert.equal(await mem.getSetting(projectKey(chat)), path);
            let tasks = await readTasks(chat);
            for (
              let i = 0;
              i < 400 && tasks.some((t) => ['running', 'queued'].includes(t.status));
              i++
            ) {
              await delay(50);
              tasks = await readTasks(chat);
            }
            assert.deepEqual(
              tasks.map((t) => t.status),
              ['completed'],
              JSON.stringify(tasks)
            );
            assert.ok(tasks[0].workspace.snapshot?.branch);
            const copy = calls.get(tasks[0].child)!.folder;
            assert.ok(existsSync(join(copy, 'tree labels.txt')));
            assert.equal(existsSync(join(home, path.slice(2), 'tree labels.txt')), false);
            assert.equal(existsSync(join(copy, 'index.html')), kind === 'draft');
            homeTurn = parentTurn(chat, source);
            const done = await orchestration(homeTurn, 'control_workers', {
              action: 'finish_run',
              runId: tasks[0].run
            });
            assert.ok(!done.refused, JSON.stringify(done));
          } finally {
            cancelParentWakes([chat]);
            closeTurn(homeTurn);
          }
        }
      );
    }

    await t.test(
      'unlinked work starts as Plan only and private mode prevents any proposal',
      async () => {
        const { id: chat } = await createChat({ title: 'Garden notes' });
        const source = crypto.randomUUID();
        await mem.db.query(
          "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Review labels')",
          [source, chat]
        );
        let research = parentTurn(chat, source);
        const request = () =>
          orchestration(research, 'spawn_worker', {
            who: 'builtin-architect',
            task: 'Review labels',
            mode: 'plan',
            worktree: 'none'
          });
        try {
          await request();
          closeTurn(research);
          const proposal = permitAsks().find((a) => a.chat === chat)!;
          assert.equal(proposal.chats?.envelope?.posture, 'plan');
          assert.equal(proposal.chats.envelope.project, undefined);
          assert.equal(proposal.chats.envelope.allowLocalPreviews, false);
          assert.equal(await answerHandoff(proposal.id, proposal.code, false), 'declined');
          await mem.setSetting('access', { ...access, privateMode: true });
          research = parentTurn(chat, source);
          assert.equal((await request()).refused, true);
          assert.ok(!permitAsks().some((a) => a.chat === chat));
          assert.equal((await readTasks(chat)).length, 0);
        } finally {
          closeTurn(research);
          await mem.setSetting('access', access);
        }
      }
    );
  }
);
