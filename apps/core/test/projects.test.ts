import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
import { basename, delimiter, dirname, join } from 'node:path';
import { existsSync, mkdirSync, realpathSync, writeFileSync, symlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ownAxes } from './fake-embed.ts';
import { handoffName, matchesProject, projectSlug } from '../src/lib/chats/projects.ts';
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
test('a file build accepts explicitly reviewed direct mode, never a plain chat fallback', () => {
  const batch = {
    provider: 'Codex',
    tasks: [{ title: 'Garden', brief: 'Build a planner.' }],
    developer: 'direct' as const,
    requiresCopy: true
  };
  const choice = { selected: [0], worktrees: false, autoSave: false, commands: false };
  assert.equal(reviewSelection(batch, choice), undefined);
  assert.equal(reviewSelection(batch, { ...choice, developer: true })?.developer, true);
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
  'a loose chat can link a project and launch isolated named and provider chains',
  { timeout: 180_000 },
  async (t) => {
    const { workflowUsage } = await import('#lib/server/ai/ledger.ts');
    const { sessionOf } = await import('#lib/server/live/session.ts');
    const { cleanChatTree, reviewChatTrees } = await import('#lib/server/live/worktree.ts');
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    const { fakeCli } = await import('./fake-cli.ts');
    const { startChats } = await import('#lib/server/live/start-chats.ts');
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
    const line = crypto.randomUUID();
    await mem.db.query(
      "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Plan then build')",
      [line, parent]
    );
    const turn = openTurn({ agent, chat: parent, access, firstLine: 1, now: new Date() })!;
    Object.assign(turn, { list: { chat: parent, line }, canStartChats: true });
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
      closeTurn(turn);
      process.env.PATH = prior;
      useCliRunner(null);
      models.useEmbedder(null);
      models.useReactor(null);
    });
    const chain = [
      {
        agentId: 'builtin-architect',
        role: 'plan',
        goal: 'Plan it',
        workspace: 'new_worktree',
        gate: 'auto',
        mode: 'plan'
      },
      {
        agentId: 'builtin-builder',
        role: 'build',
        goal: 'Build it',
        workspace: 'shared_worktree',
        gate: 'auto',
        mode: 'ask'
      }
    ] as const;
    const direct = chain.map(({ agentId: _id, ...step }) => ({
      ...step,
      provider: 'codex' as const,
      model: 'gpt-5.4',
      reasoning: 'xhigh'
    }));
    const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
    const key = chatChoiceKey(parent);
    const profile = idOf(agent);
    const original = { profile, mode: 'auto', autoProject: '~/Different' };
    await mem.setSetting(key, original);
    const result = await startChats(
      turn,
      [
        { title: 'WX-1 · Plan → Build', brief: 'Make labels', chain: [...chain] },
        { title: 'WX-2 · Plan → Build', brief: 'Make labels with Codex', chain: direct }
      ],
      'Orchard labels'
    );
    const read = () => permitAsks().find((a) => a.chat === parent)!;
    const card = read();
    assert.ok(card?.chats?.needsProject, JSON.stringify(result));
    assert.equal(card.chats.projectName, 'Orchard labels');
    removeHandoff(card.id);
    await restoreHandoffs();
    const restored = read();
    const { id } = await changeProject({ action: 'create', name: 'Orchard labels' });
    assert.ok(id);
    const prepare = (code: string, switchToAsk?: true) =>
      changeProject({
        action: 'prepare',
        chat: parent,
        id,
        proposal: restored.id,
        code,
        switchToAsk
      });
    await assert.rejects(prepare(card.code, true), { status: 409 });
    assert.deepEqual(await mem.getSetting(key), original);
    assert.ok(read().chats?.needsProject);
    assert.ok(!(await mem.getSetting(projectKey(parent))));
    await mem.setSetting(treeKey(parent), { folder: 'locked' });
    await assert.rejects(prepare(restored.code, true), (e: unknown) => {
      const err = e as { status: number; body: { needsAskMode?: boolean; message: string } };
      return err.status === 409 && /worktree/.test(err.body.message);
    });
    assert.deepEqual(await mem.getSetting(key), original);
    await mem.db.query('delete from settings where key=$1', [treeKey(parent)]);
    await prepare(restored.code, true);
    assert.deepEqual(await mem.getSetting(key), { profile, mode: 'ask' });
    const ready = read();
    assert.equal(ready.chats?.needsProject, undefined);
    assert.equal(ready.chats?.project, '~/Uuli/Projects/orchard-labels');
    assert.notEqual(ready.code, restored.code);
    assert.equal(
      (await mem.db.query('select id from workflow_runs where parent_chat_id=$1', [parent])).rows
        .length,
      0
    );
    const chains = ready.chats!.tasks.map((task) => task.chain!);
    assert.deepEqual(chains[0], chain);
    assert.equal(chains[1].length, 2);
    for (const step of chains[1]) {
      assert.match(step.agentId, /^inline-/);
      assert.deepEqual(ready.chats?.specialists?.find((a) => a.id === step.agentId)?.spec, {
        provider: 'codex',
        model: 'gpt-5.4',
        reasoning: 'xhigh',
        mode: step.mode
      });
    }
    const choice = {
      selected: [0, 1],
      chains,
      worktrees: true,
      commands: false,
      autoSave: false
    };
    assert.equal(await answerHandoff(ready.id, restored.code, true, choice), false);
    assert.ok(await answerHandoff(ready.id, ready.code, true, choice));
    const readTasks = async (chat = parent) =>
      (
        await mem.db.query<{
          status: string;
          receipt: unknown;
          child: string;
          run: string;
          agent: string;
          files?: string[];
        }>(
          `select t.status,t.receipt,t.child_chat_id as child,t.run_id as run,
             t.agent_id as agent,e.payload->'deltaFiles' as files
           from workflow_tasks t join workflow_runs r on t.run_id=r.id
           left join workflow_events e on e.task_id=t.id and e.kind='build_delta'
           where r.parent_chat_id=$1 order by t.run_id,t.stage_id`,
          [chat]
        )
      ).rows;
    let tasks = await readTasks();
    for (let i = 0; i < 1800 && tasks.some((t) => ['running', 'queued'].includes(t.status)); i++) {
      await delay(50);
      tasks = await readTasks();
    }
    assert.deepEqual(
      tasks.map((t) => t.status),
      Array(4).fill('completed'),
      JSON.stringify(tasks)
    );
    const children = tasks.map((t) => t.child);
    const folders = new Set<string>();
    const project = join(home, 'Uuli', 'Projects', 'orchard-labels');
    assert.equal(existsSync(join(project, 'tree labels.txt')), false);
    assert.equal(calls.size, 4);
    for (const i of [0, 2]) {
      const [first, second] = tasks.slice(i, i + 2);
      assert.equal(first.run, second.run);
      assert.deepEqual(second.files, ['tree labels.txt']);
      const folder = calls.get(first.child)!.folder;
      assert.equal(calls.get(second.child)!.folder, folder);
      folders.add(folder);
      for (const row of [first, second]) {
        const selected = await mem.getSetting<{ profile: string; mode: string }>(
          chatChoiceKey(row.child)
        );
        assert.equal(selected?.profile, profile);
        assert.equal(selected.mode, row === first ? 'plan' : 'ask');
        const call = calls.get(row.child)!;
        assert.equal(call.provider, 'codex');
        if (row.agent.startsWith('inline-')) {
          assert.equal(call.model, 'gpt-5.4');
          assert.equal(call.effort, 'xhigh');
        }
      }
    }
    assert.deepEqual(
      tasks.map((t) => t.agent).sort(),
      chains
        .flat()
        .map((s) => s.agentId)
        .sort()
    );
    assert.equal(folders.size, 2);
    const reviews = await reviewChatTrees(children, () => false);
    assert.equal(reviews.length, 2);
    for (const review of reviews) {
      assert.ok('deleteToken' in review, JSON.stringify(review));
      assert.equal(review.chats.length, 2);
      assert.equal(review.dirty, true);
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
    await t.test(
      'a requested build never falls back to a plain chat when file access or isolation is unavailable',
      async () => {
        const { id: chat } = await createChat({ title: 'Garden notes' });
        const line = crypto.randomUUID();
        await mem.db.query(
          "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Build labels')",
          [line, chat]
        );
        const turn = openTurn({ agent, chat, access, firstLine: 1, now: new Date() })!;
        Object.assign(turn, { list: { chat, line }, canStartChats: true });
        const task = { title: 'Labels', brief: 'Make labels' };
        try {
          for (const overrides of [
            { liveWrites: false },
            { liveReads: false },
            { aiReadsText: false },
            { privateMode: true }
          ]) {
            await mem.setSetting('access', { ...access, ...overrides });
            const result = await startChats(turn, [task], 'Labels');
            assert.ok(result.refused);
            assert.match(result.notes[0], /Settings|Private Mode/);
          }
          await mem.setSetting('access', access);
          await mem.db.query('update chats set title_private=true where id=$1', [chat]);
          assert.match(
            (await startChats(turn, [task], undefined, { autoSave: true })).notes[0],
            /private/
          );
          await mem.db.query('update chats set title_private=false where id=$1', [chat]);
          mkdirSync(join(home, 'Sketches'));
          await mem.setSetting(projectKey(chat), '~/Sketches');
          for (const blocked of [
            await startChats(turn, [task], 'Garden planner'),
            await startChats(turn, [{ ...task, preview: true }]),
            await startChats(turn, [task], undefined, { autoSave: true }),
            await startChats(turn, [task], undefined, { commands: true }),
            await startChats(turn, [task], undefined, { commandPrefixes: ['node --test'] })
          ]) {
            assert.ok(blocked.refused);
            assert.match(blocked.notes[0], /Git project/);
          }
          assert.ok(!permitAsks().some((a) => a.chat === chat));
          assert.equal((await readTasks(chat)).length, 0);
        } finally {
          closeTurn(turn);
          await mem.setSetting('access', access);
        }
      }
    );
    await t.test(
      'ordinary Git handoff review suggests a copy unless the person opted out',
      async () => {
        const { isolationKey } = await import('#lib/server/folder-defaults.ts');
        for (const preference of [undefined, true, false]) {
          const { id: chat } = await createChat({ title: 'Garden notes' });
          const line = crypto.randomUUID();
          await mem.db.query(
            "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Review labels')",
            [line, chat]
          );
          await mem.setSetting(projectKey(chat), '~/Uuli/Projects/orchard-labels');
          if (preference !== undefined) await mem.setSetting(isolationKey(chat), preference);
          const turn = openTurn({ agent, chat, access, firstLine: 1, now: new Date() })!;
          Object.assign(turn, { list: { chat, line }, canStartChats: true });
          await startChats(turn, [{ title: 'Labels', brief: 'Review labels' }]);
          closeTurn(turn);
          const pending = permitAsks().find((a) => a.chat === chat)!;
          assert.equal(pending.chats?.preferCopy, preference !== false);
          assert.equal(pending.chats?.requiresCopy, undefined);
          assert.equal(await answerHandoff(pending.id, pending.code, false), 'declined');
        }
      }
    );
    for (const scenario of [
      'existing',
      'seed',
      'single',
      'primary',
      'primary-existing',
      'optional'
    ] as const) {
      await t.test('one reviewed start from chat · ' + scenario, async () => {
        const { id: chat } = await createChat({ title: 'Garden planner' });
        const line = crypto.randomUUID();
        await mem.db.query(
          "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Build labels')",
          [line, chat]
        );
        const key = chatChoiceKey(chat);
        await mem.setSetting(key, original);
        const turn = openTurn({ agent, chat, access, firstLine: 1, now: new Date() })!;
        Object.assign(turn, { list: { chat, line }, canStartChats: true });
        const name = 'Garden ' + scenario;
        const usingCurrent = scenario === 'primary' || scenario === 'primary-existing';
        const single = scenario === 'single' || usingCurrent || scenario === 'optional';
        const existing = scenario === 'existing' || scenario === 'primary-existing';
        const task = { title: 'Labels', brief: single ? 'Build it' : 'Make labels' };
        await startChats(
          turn,
          usingCurrent
            ? [task]
            : single
              ? [{ ...task, agentId: 'builtin-builder' }]
              : [{ ...task, chain: [chain[0], direct[1]] }],
          scenario === 'optional' ? undefined : name,
          usingCurrent ? { autoSave: true } : undefined
        );
        closeTurn(turn);
        const pending = permitAsks().find((a) => a.chat === chat)!;
        const batch = pending.chats!;
        assert.equal(batch.sourceLine, line);
        assert.equal(batch.providerSpec?.provider, 'codex');
        assert.equal(batch.resetMode, undefined);
        if (scenario === 'optional') {
          assert.equal(batch.offerProject, true);
          assert.equal(batch.requiresCopy, undefined);
        } else {
          assert.equal(batch.needsProject, true);
          if (single) assert.equal(batch.requiresCopy, true);
        }
        const reviewed = {
          selected: [0],
          specialists: [batch.tasks[0].agentId ?? ''],
          overrides: [''],
          briefs: [task.brief],
          gates: ['auto'],
          modes: ['ask'],
          developer: false,
          worktrees: true,
          commands: false,
          autoSave: usingCurrent,
          ...(single ? {} : { chains: [batch.tasks[0].chain] })
        };
        const { GET } = await import('../src/routes/api/projects/+server.ts');
        const { POST } = await import('../src/routes/api/permits/[id]/+server.ts');
        let draft;
        if (scenario === 'seed') {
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
        const choice = existing
          ? {
              id,
              ...(await (
                await GET({ url: new URL('http://localhost/api/projects?review=' + id) })
              ).json())
            }
          : { name, draft };
        const run = () => answerHandoff(pending.id, pending.code, true, reviewed, choice);
        const click = async () => {
          const response = await POST({
            params: { id: pending.id },
            request: new Request('http://localhost/api/permits/' + pending.id, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                allow: true,
                code: pending.code,
                selection: reviewed,
                project: choice
              })
            })
          } as Parameters<typeof POST>[0]);
          return response.json();
        };
        assert.equal(await answerHandoff(pending.id, 'stale', true, reviewed, choice), false);
        assert.equal(
          await answerHandoff(
            pending.id,
            pending.code,
            true,
            { ...reviewed, worktrees: false },
            choice
          ),
          false
        );
        if (existing) {
          await assert.rejects(
            answerHandoff(pending.id, pending.code, true, reviewed, {
              id,
              base: 'head',
              switchToAsk: true
            }),
            { status: 409 }
          );
        } else {
          await assert.rejects(
            answerHandoff(pending.id, pending.code, true, reviewed, {
              name,
              draft: '0'.repeat(64),
              switchToAsk: true
            })
          );
        }
        assert.deepEqual(await mem.getSetting(key), original);
        assert.ok(!(await mem.getSetting(projectKey(chat))));
        assert.equal((await readTasks(chat)).length, 0);
        assert.equal(existsSync(join(home, 'Uuli', 'Projects', projectSlug(name))), false);
        assert.deepEqual(await Promise.all([click(), click().catch((e) => e.status)]), [
          { ok: true, outcome: 'started' },
          404
        ]);
        assert.equal(await run(), false);
        assert.deepEqual(await mem.getSetting(key), { profile, mode: 'auto' });
        const slug = existing ? 'orchard-labels' : projectSlug(name);
        assert.equal(await mem.getSetting(projectKey(chat)), '~/Uuli/Projects/' + slug);
        let tasks = await readTasks(chat);
        for (
          let i = 0;
          i < 600 && tasks.some((t) => ['running', 'queued'].includes(t.status));
          i++
        ) {
          await delay(50);
          tasks = await readTasks(chat);
        }
        assert.deepEqual(
          tasks.map((t) => t.status),
          Array(single ? 1 : 2).fill('completed'),
          JSON.stringify(tasks)
        );
        assert.equal(new Set(tasks.map((t) => t.run)).size, 1);
        const folder = calls.get(tasks.at(-1)!.child)!.folder;
        assert.equal(existsSync(join(folder, 'tree labels.txt')), true);
        assert.equal(existsSync(join(folder, 'index.html')), !!draft);
        assert.equal(existsSync(join(home, 'Uuli', 'Projects', slug, 'tree labels.txt')), false);
        if (usingCurrent) {
          const [{ child, run }] = tasks;
          assert.equal(calls.get(child)?.provider, 'codex');
          assert.equal(
            (await mem.getSetting<{ profile: string }>(chatChoiceKey(child)))?.profile,
            profile
          );
          const {
            rows: [state]
          } = await mem.db.query<{ stage: import('#lib/server/workflows/engine.ts').Step }>(
            'select stages->0 as stage from workflow_runs where id=$1',
            [run]
          );
          assert.equal(state.stage.permissions?.autoSave, true);
          assert.equal(state.stage.permissions?.commands, false);
          assert.equal(state.stage.permissions?.parent, chat);
          assert.equal(sessionOf(child)?.fileSaving, 'review');
          assert.ok(!sessionOf(child)?.commandsFine);
          assert.ok(!sessionOf(chat));
        }
      });
    }
    await t.test(
      'linked solo work keeps its copy and cannot launch as an ordinary chat',
      async () => {
        const { id: chat } = await createChat({ title: 'Garden calendar' });
        await changeProject({ action: 'link', chat, id });
        const line = crypto.randomUUID();
        await mem.db.query(
          "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Build labels')",
          [line, chat]
        );
        const turn = openTurn({ agent, chat, access, firstLine: 1, now: new Date() })!;
        Object.assign(turn, { list: { chat, line }, canStartChats: true });
        await startChats(turn, [{ title: 'Labels', brief: 'Build it' }], undefined, {
          autoSave: true
        });
        closeTurn(turn);
        const pending = permitAsks().find((a) => a.chat === chat)!;
        assert.equal(pending.chats?.requiresCopy, true);
        assert.equal(pending.chats?.base, 'local main');
        assert.equal(pending.chats?.needsProject, undefined);
        const reviewed = { selected: [0], worktrees: false, commands: false, autoSave: false };
        assert.equal(await answerHandoff(pending.id, pending.code, true, reviewed), false);
        assert.equal((await readTasks(chat)).length, 0);
        assert.equal(
          await answerHandoff(pending.id, pending.code, true, {
            ...reviewed,
            worktrees: true,
            autoSave: true
          }),
          'started'
        );
        let tasks = await readTasks(chat);
        for (
          let i = 0;
          i < 600 && tasks.some((t) => ['running', 'queued'].includes(t.status));
          i++
        ) {
          await delay(50);
          tasks = await readTasks(chat);
        }
        assert.deepEqual(
          tasks.map((t) => t.status),
          ['completed']
        );
        const call = calls.get(tasks[0].child)!;
        assert.equal(call.provider, 'codex');
        assert.equal(existsSync(join(call.folder, 'tree labels.txt')), true);
        assert.equal(existsSync(join(project, 'tree labels.txt')), false);
      }
    );
  }
);
