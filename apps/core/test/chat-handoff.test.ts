import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = useThrowawayHome('chat-handoff', { scan: true, closeMemory: true });
const home = join(dir, 'home');
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { toolThrough } = await import('./tool-notes.ts');
const { createChat, listChats, getChat, say, activeChats } =
  await import('../src/lib/server/chats.ts');
const { createFolder } = await import('../src/lib/server/chat-folders.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const { HANDOFF_REQUEST } = await import('../src/lib/permits/types.ts');
const tasks = [
  { title: 'Orchard layout', brief: 'Map the pear grove and verify row spacing.' },
  { title: 'Windbreak', brief: 'Count the hedge seedlings.' },
  { title: 'Water lines', brief: 'Check the drip timer and confirm pressure.' }
];
const access = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true
};
before(async () => {
  const models = await import('@uuli/models');
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
  await (await memory()).setSetting('access', access);
});
after(async () => {
  useCliRunner(null);
  const models = await import('@uuli/models');
  models.useEmbedder(null);
  models.useReactor(null);
});
async function until(check: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail('Expected state was never reached');
}
async function settled(parent: string) {
  const { workers } = await import('../src/lib/server/workflows/active.ts');
  await until(() => ![...workers.values()].some((w) => w.run.parent_chat_id === parent));
  const result = await (
    await memory()
  ).db.query<{ status: string; receipt: unknown }>(
    'select t.status,t.receipt from workflow_tasks t join workflow_runs r on r.id=t.run_id where r.parent_chat_id=$1',
    [parent]
  );
  assert.equal(result.rows.length, 2);
  for (const task of result.rows) {
    assert.equal(task.status, 'completed');
    assert.ok(task.receipt);
  }
}
const choice = { selected: [0, 2], worktrees: false, commands: false, autoSave: false };
test('one review starts just the chosen items concurrently, with separate context and no shared approvals', async () => {
  const folder = await createFolder('Growing season');
  const { id } = await createChat({ folder: folder!.id, title: 'Spring work' });
  const { chatChoiceKey, idOf } = await import('../src/lib/server/chat-models.ts');
  const { folderKey } = await import('../src/lib/server/folder-defaults.ts');
  const mem = await memory();
  await mem.setSetting(folderKey(folder!.id), {
    choice: { profile: idOf(access.agent), mode: 'auto' }
  });
  const finish = Promise.withResolvers<void>();
  let parent = true;
  const inputs: string[] = [];
  let receipt = '';
  useCliRunner(
    fakeCli(async (run) => {
      if (parent) {
        parent = false;
        receipt = await toolThrough(run, 'start_chats', { tasks });
        return { text: 'Check the sidebar.' };
      }
      inputs.push(run.input);
      await finish.promise;
      return { text: 'Survey complete.' };
    }).runner
  );
  try {
    const first = say(id, 'Start separate chats for spring work.');
    await until(() => permitAsks().length > 0 || !!receipt);
    const ask = permitAsks()[0];
    assert.ok(ask?.chats, receipt);
    assert.deepEqual(ask.chats.tasks, tasks);
    const reply = (selection: unknown) =>
      answerPermit(ask.id, ask.code, true, undefined, undefined, selection);
    for (const invalid of [
      undefined,
      { ...choice, selected: [] },
      { ...choice, modes: ['auto', 'ask', 'ask'] },
      { ...choice, specialists: ['unavailable', '', ''] },
      { ...choice, developer: true },
      { ...choice, selected: [1, 1] },
      { ...choice, selected: [3] },
      { ...choice, worktrees: true },
      { ...choice, commands: true }
    ])
      assert.equal(reply(invalid), false);
    assert.equal(reply(choice), true);
    assert.equal(reply(choice), false);
    await first;
    assert.match(receipt, /Started 2 of 2/);
    await until(() => inputs.length >= 2);
    const children = (await listChats()).filter((row) => row.context === 'handoff:' + id);
    assert.equal(children.length, 2);
    for (const i of choice.selected) {
      const row = children.find((row) => row.title === tasks[i].title)!;
      assert.equal(row.folder_id, folder!.id);
      assert.deepEqual(await mem.getSetting(chatChoiceKey(row.id)), {
        profile: idOf(access.agent)
      });
      assert.ok(Object.hasOwn(activeChats(), row.id));
      const lines = (await getChat(row.id))!.messages;
      assert.equal(lines[0].role, 'uuli');
      assert.ok(lines[0].text.includes(tasks[i].brief));
      assert.equal(lines[1].text, HANDOFF_REQUEST);
      assert.ok(inputs.some((input) => input.includes(tasks[i].brief)));
    }
    for (const input of inputs) {
      assert.ok(!input.includes(tasks[1].brief));
      assert.equal(tasks.filter((t) => input.includes(t.brief)).length, 1);
    }
  } finally {
    finish.resolve();
    await until(() => !Object.keys(activeChats()).length);
    await settled(id);
  }
});
test('declining or changing access during review starts nothing', async () => {
  for (const approve of [false, true]) {
    const { id } = await createChat({});
    useCliRunner(
      fakeCli(async (run) => ({
        text: await toolThrough(run, 'start_chats', { tasks: tasks.slice(0, 1) })
      })).runner
    );
    const first = say(id, 'Start a chat for the orchard.');
    await until(() => !!permitAsks().length);
    const ask = permitAsks()[0];
    if (approve) await (await memory()).setSetting('access', { ...access, aiReadsText: false });
    assert.ok(
      answerPermit(
        ask.id,
        ask.code,
        approve,
        undefined,
        undefined,
        approve ? { ...choice, selected: [0] } : undefined
      )
    );
    await first;
    await (await memory()).setSetting('access', access);
    assert.ok(!(await listChats()).some((row) => row.context === 'handoff:' + id));
  }
});

test(
  'Codex can start isolated parallel sessions only with the reviewed permissions',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { sessionOf } = await import('../src/lib/server/live/session.ts');
    const { projectKey } = await import('../src/lib/server/folder-defaults.ts');
    const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
    const repo = join(home, 'Code', 'orchard');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'README.md'), 'Orchard map');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-C',
          repo,
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          ...args
        ],
        { env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }
      );
    git('init', '-qb', 'main');
    git('add', 'README.md');
    git('commit', '-qm', 'Initial map');
    const mem = await memory();
    await mem.setSetting('access', { ...access, agent: { cli: 'codex' }, liveWrites: true });
    const { id } = await createChat({ title: 'Growing plan' });
    await mem.setSetting(projectKey(id), '~/Code/orchard');
    await mem.db.query('update chats set title_private=true where id=$1', [id]);
    let calls = 0;
    let response = '';
    useCliRunner(
      fakeCli(async (run) => {
        if (++calls === 1) {
          const r = await handleLocalMcp(
            new Request('http://127.0.0.1/mcp/local', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
                authorization: 'Bearer ' + run.env?.UULI_LOCAL_TOKEN,
                'mcp-protocol-version': '2025-06-18'
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'start_chats', arguments: { tasks } }
              })
            })
          );
          response = await r.text();
        }
        return { text: 'Ready.' };
      }).runner
    );
    const first = say(id, 'Start a separate chat for each part of the plan.');
    await until(() => !!permitAsks().length || !!response);
    const ask = permitAsks()[0];
    assert.equal(ask?.chats?.base, 'local main', response);
    assert.ok(
      answerPermit(ask.id, ask.code, true, undefined, undefined, {
        ...choice,
        worktrees: true,
        commands: true,
        autoSave: true
      })
    );
    await first;
    assert.match(response, /Started 2 of 2/);
    await until(() => !Object.keys(activeChats()).length);
    await settled(id);
    const children = (await listChats()).filter((row) => row.context === 'handoff:' + id);
    assert.equal(children.length, 2);
    const paths = new Set<string>();
    for (const row of children) {
      const { markedPrivate } = await import('../src/lib/server/chat-privacy.ts');
      assert.ok((await markedPrivate([row])).has(row.id));
      const session = sessionOf(row.id);
      assert.ok(session?.worktree);
      assert.equal(session.commandsFine, true);
      assert.equal(session.fileSaving, 'auto');
      assert.ok(!session.fetchesFine && !session.commitsFine);
      paths.add(session.folder);
    }
    const { checkout, checkoutStats } = await import('#lib/server/live/commit.ts');
    const path = [...paths][0];
    const { parent } = await checkout(path);
    writeFileSync(join(path, 'README.md'), 'New map\n');
    writeFileSync(join(path, 'extra.txt'), 'Another map');
    const stats = await checkoutStats(path, parent);
    assert.deepEqual(
      stats?.map((row) => row.path),
      ['README.md', 'extra.txt']
    );
    assert.ok(stats?.[0].change.startsWith('+1'));
    assert.equal(paths.size, 2);
    assert.ok(!sessionOf(id));
    assert.equal(calls, 3);
  }
);

test(
  'reviewed Developer Mode specialists keep Ask and Plan on separate real worktrees',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { sessionOf, setPreset } = await import('../src/lib/server/live/session.ts');
    const { developerIdentity, folderKey } = await import('../src/lib/server/folder-defaults.ts');
    const { startChats } = await import('../src/lib/server/live/start-chats.ts');
    const { beginWork } = await import('../src/lib/server/live/worktree.ts');
    const { chatChoiceKey, idOf } = await import('../src/lib/server/chat-models.ts');
    const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
    const repo = join(realpathSync(home), 'Code', 'reviewed');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-C',
          repo,
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          ...args
        ],
        { env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }
      );
    git('init', '-qb', 'main');
    git('commit', '--allow-empty', '-qm', 'Fixture');
    const mem = await memory();
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
    const oldPath = process.env.PATH;
    process.env.PATH = bin + ':' + oldPath;
    const agent = { cli: 'codex' as const, profileDir: join(home, '.codex') };
    mkdirSync(agent.profileDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(agent.profileDir, 'config.toml'), '');
    const profile = idOf(agent);
    const settings = { ...access, agent, liveWrites: true };
    await mem.setSetting('access', settings);
    const folder = (await createFolder('Reviewed'))!.id;
    const project = '~/Code/reviewed';
    await mem.setSetting(folderKey(folder), {
      project,
      isolated: true,
      choice: { profile, mode: 'auto' },
      developer: { scope: 'folder', identity: developerIdentity(folder, repo), connections: [] }
    });
    const { id } = await createChat({ folder, title: 'Parent' });
    await mem.setSetting(chatChoiceKey(id), { profile, mode: 'auto', autoProject: project });
    const source = await beginWork(id, repo, 'local', undefined, false);
    assert.ok(source.ok);
    assert.ok(setPreset(id, source.session.id, profile, 'auto'));
    const line = crypto.randomUUID();
    await mem.db.query(
      "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Start both chats')",
      [line, id]
    );
    const turn = openTurn({ agent, chat: id, access: settings, firstLine: 1, now: new Date() })!;
    Object.assign(turn, {
      list: { chat: id, line },
      native: { trusted: true },
      canStartChats: true
    });
    let calls = 0;
    useCliRunner(
      fakeCli(() => {
        calls++;
        return { text: 'Ready.' };
      }).runner
    );
    try {
      const run = startChats(turn, tasks.slice(0, 2));
      await until(() => permitAsks().some((a) => !!a.chats));
      const ask = permitAsks().find((a) => a.chats)!;
      assert.equal(ask.chats!.developer, 'isolated');
      assert.ok(
        ask.chats!.specialists?.some((a) => a.id === 'builtin-builder'),
        'fixture roster includes builder'
      );
      assert.ok(
        answerPermit(ask.id, ask.code, true, undefined, undefined, {
          ...choice,
          selected: [0, 1],
          developer: true,
          specialists: ['builtin-architect', 'builtin-builder'],
          modes: ['plan', 'ask']
        })
      );
      const response = await run;
      assert.match(JSON.stringify(response), /Started 2 of 2/);
      await settled(id);
      const children = (await listChats()).filter((c) => c.context === 'handoff:' + id);
      assert.equal(children.length, 2);
      const checkouts = new Set([source.session.folder]);
      for (const child of children) {
        const session = sessionOf(child.id);
        assert.equal(session?.worktree?.source, repo);
        assert.ok(session && !session.preset && !session.commitsFine && !session.fetchesFine);
        checkouts.add(session.folder);
        const selected = await mem.getSetting<{ mode: string; profile: string }>(
          chatChoiceKey(child.id)
        );
        assert.equal(selected?.profile, profile);
        assert.equal(selected.mode, child.title === tasks[0].title ? 'plan' : 'ask');
      }
      assert.equal(checkouts.size, 3);
      assert.equal(calls, 2);
    } finally {
      process.env.PATH = oldPath;
      closeTurn(turn);
      await mem.setSetting('access', access);
    }
  }
);
