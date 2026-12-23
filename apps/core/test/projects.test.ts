import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ownAxes } from './fake-embed.ts';
import { handoffName, matchesProject, projectSlug } from '../src/lib/chats/projects.ts';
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
test(
  'creation never follows a link to an existing project',
  { skip: process.platform === 'win32' },
  async () => {
    symlinkSync(home, join(home, 'Uuli', 'Projects', 'linked'));
    await assert.rejects(changeProject({ action: 'create', name: 'Linked' }), { status: 409 });
  }
);
test(
  'a loose chat can restore a proposal, link a project and separately approve two isolated stages',
  { skip: process.platform !== 'darwin' },
  async (t) => {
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
    writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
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
    process.env.PATH = bin + ':' + prior;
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
    useCliRunner(fakeCli(() => ({ text: 'Ready.' })).runner);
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
    const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
    const key = chatChoiceKey(parent);
    const profile = idOf(agent);
    const original = { profile, mode: 'auto', autoProject: '~/Different' };
    await mem.setSetting(key, original);
    const result = await startChats(
      turn,
      [{ title: 'WX-1 · Plan → Build', brief: 'Make labels', chain: [...chain] }],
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
    await assert.rejects(prepare(restored.code), (e: unknown) => {
      const err = e as { status: number; body: { needsAskMode?: boolean; message: string } };
      return err.status === 409 && err.body.needsAskMode === true;
    });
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
    const choice = {
      selected: [0],
      chains: [chain],
      worktrees: true,
      commands: false,
      autoSave: false
    };
    assert.equal(await answerHandoff(ready.id, restored.code, true, choice), false);
    assert.ok(await answerHandoff(ready.id, ready.code, true, choice));
    const readTasks = async () =>
      (
        await mem.db.query<{ status: string; receipt: unknown }>(
          'select t.status,t.receipt from workflow_tasks t join workflow_runs r on t.run_id=r.id where r.parent_chat_id=$1',
          [parent]
        )
      ).rows;
    let tasks = await readTasks();
    for (let i = 0; i < 350 && tasks.some((t) => ['running', 'queued'].includes(t.status)); i++) {
      await delay(50);
      tasks = await readTasks();
    }
    assert.deepEqual(
      tasks.map((t) => t.status),
      ['completed', 'completed'],
      JSON.stringify(tasks)
    );
  }
);
