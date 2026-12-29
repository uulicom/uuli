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
const { answerHandoff, restoreHandoffs, proposalNotes } =
  await import('#lib/server/workflows/proposals.ts');
const { permitAsks, removeHandoff } = await import('../src/lib/server/ai/permits.ts');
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
  const { queueIdle } = await import('../src/lib/server/workflows/runtime.ts');
  await until(queueIdle);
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
async function cancelPausedWorker(parent: string, openQuestion?: string) {
  const { answerWorkflowInput } = await import('#lib/server/workflows/input.ts');
  const card = permitAsks().find((a) => a.local?.workflowInput?.parent === parent);
  assert.ok(card?.questions?.[0]);
  const question = card.questions[0];
  if (openQuestion) {
    assert.equal(question.question, openQuestion);
    assert.deepEqual(question.choices, []);
  } else assert.ok(question.choices.length);
  assert.ok(await answerWorkflowInput(card.id, card.code, false, undefined));
  await until((await import('#lib/server/workflows/runtime.ts')).queueIdle);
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
    const reply = (selection: unknown) => answerHandoff(ask.id, ask.code, true, selection);
    for (const invalid of [
      undefined,
      { ...choice, selected: [] },
      { ...choice, modes: ['auto', 'ask', 'ask'] },
      { ...choice, specialists: ['unavailable', '', ''] },
      { ...choice, overrides: ['inline-1', '', ''] },
      { ...choice, developer: true },
      { ...choice, selected: [1, 1] },
      { ...choice, selected: [3] },
      { ...choice, worktrees: true },
      { ...choice, commands: true }
    ])
      assert.equal(await reply(invalid), false);
    assert.equal(await reply(choice), 'started');
    assert.equal(await reply(choice), false);
    await first;
    assert.match(receipt, /waiting for the user/);
    assert.doesNotMatch(receipt, /declined|expired/);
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
test('a silent worker pauses for retry with an explicit failure while the parent stays untimed', async () => {
  const { id } = await createChat({});
  const { queueIdle } = await import('../src/lib/server/workflows/runtime.ts');
  let isParent = true;
  let system = '';
  let limit: number | undefined;
  useCliRunner(
    fakeCli(async (run) => {
      if (isParent) {
        isParent = false;
        assert.equal(run.turnTime?.idleLimitMs, undefined);
        await toolThrough(run, 'start_chats', { tasks: [tasks[0]] });
        return { text: 'Check the sidebar.' };
      }
      limit = run.turnTime?.idleLimitMs;
      system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1];
      return { timedOut: true };
    }).runner
  );
  const parent = say(id, 'Start a separate chat for the orchard layout.');
  await until(() => !!permitAsks().length);
  const [card] = permitAsks();
  assert.equal(
    await answerHandoff(card.id, card.code, true, { ...choice, selected: [0] }),
    'started'
  );
  await parent;
  await until(() => limit !== undefined);
  await until(queueIdle);
  assert.equal(limit, 240000);
  assert.match(system, /report_handoff .*always allowed.*read-only or no tools/);
  const { rows } = await (
    await memory()
  ).db.query<{ status: string; receipt: { outcome: string; summary: string } }>(
    'select t.status,t.receipt from workflow_tasks t join workflow_runs r on r.id=t.run_id where r.parent_chat_id=$1',
    [id]
  );
  assert.equal(rows[0].status, 'waiting_user');
  assert.equal(rows[0].receipt.outcome, 'failed');
  assert.match(rows[0].receipt.summary, /worker timed out/);
  await cancelPausedWorker(id);
});

test('a lost final message preserves completed and findings receipts and still honors failed checks', async () => {
  const { queueIdle } = await import('../src/lib/server/workflows/runtime.ts');
  const { trackRequest } = await import('#lib/server/ai/health.ts');
  const { stopAnswer } = await import('#lib/server/chats.ts');
  for (const outcome of [
    'completed',
    'findings',
    'bad check',
    'blocked',
    'invalid',
    'stop',
    'quota'
  ] as const) {
    const { id } = await createChat({});
    let parent = true;
    let limit: number | undefined;
    const summary = 'The pear orchard has five rows.';
    useCliRunner(
      fakeCli(async (run) => {
        if (parent) {
          parent = false;
          await toolThrough(run, 'start_chats', { tasks: [tasks[0]] });
          return { text: 'Review the work.' };
        }
        if (run.turnTime?.idleLimitMs === undefined) return { text: 'A summary.' };
        await toolThrough(run, 'report_handoff', {
          summary,
          outcome: ['bad check', 'quota', 'stop'].includes(outcome)
            ? 'completed'
            : outcome === 'invalid'
              ? 'findings'
              : outcome,
          checks: [{ name: 'Count', passed: outcome !== 'bad check' }],
          ...(outcome === 'findings'
            ? {
                findings: [
                  { id: 'water', severity: 'suggestion', summary: 'Review the watering schedule.' }
                ]
              }
            : {}),
          ...(outcome === 'blocked' ? { guidance: 'Which row should I plant first?' } : {})
        });
        limit = run.turnTime?.idleLimitMs;
        if (outcome === 'quota') trackRequest(access.agent)({ ok: false, why: 'limit' });
        if (outcome === 'stop') {
          const { workers } = await import('#lib/server/workflows/active.ts');
          const child = [...workers.keys()].find(
            (key) => workers.get(key)!.run.parent_chat_id === id
          )!;
          stopAnswer(child, (await getChat(child))!.messages.findLast((m) => m.role === 'you')!.id);
        }
        return outcome === 'findings' ? { code: 1 } : { timedOut: true };
      }).runner
    );
    const original = say(id, 'Ask for a separate chat to count orchard rows.');
    await until(() => permitAsks().some((a) => a.chat === id));
    const card = permitAsks().find((a) => a.chat === id)!;
    assert.equal(
      await answerHandoff(card.id, card.code, true, { ...choice, selected: [0] }),
      'started'
    );
    await original;
    await until(() => limit !== undefined);
    await until(queueIdle);
    const { rows } = await (
      await memory()
    ).db.query<{
      status: string;
      child_chat_id: string;
      receipt: { summary: string; outcome: string };
    }>(
      'select t.status,t.child_chat_id,t.receipt from workflow_tasks t join workflow_runs r on r.id=t.run_id where r.parent_chat_id=$1',
      [id]
    );
    const row = rows[0];
    const terminal = outcome !== 'blocked' && outcome !== 'invalid';
    assert.equal(limit, terminal ? 25000 : 240000, outcome);
    if (outcome === 'quota' || outcome === 'stop') {
      trackRequest(access.agent)({ ok: true });
      assert.equal(row.status, outcome === 'quota' ? 'paused_quota' : 'cancelled');
      continue;
    }
    assert.equal(
      row.status,
      terminal && outcome !== 'bad check' ? 'completed' : 'waiting_user',
      outcome
    );
    if (terminal) {
      assert.equal(row.receipt.summary, summary);
      assert.equal(row.receipt.outcome, outcome === 'bad check' ? 'completed' : outcome);
      const reply = (await getChat(row.child_chat_id))!.messages.at(-1)!;
      assert.equal(reply.text, summary);
      assert.ok(!reply.failed);
    }
    if (row.status === 'waiting_user')
      await cancelPausedWorker(
        id,
        outcome === 'blocked' ? 'Which row should I plant first?' : undefined
      );
  }
});
test('Launch survives the end of a turn and a new session. Old codes and duplicate replies cannot run it', async () => {
  const { id } = await createChat({ title: 'Branch survey' });
  let receipt = '';
  useCliRunner(
    fakeCli(async (run) => {
      receipt = await toolThrough(run, 'handoff_work', { tasks: tasks.slice(0, 1) });
      return { text: 'All benchmark runs completed.' };
    }).runner
  );
  await say(id, 'Delegate a survey.');
  assert.match(receipt, /waiting for the user/);
  const msg = (await getChat(id))!.messages.at(-1)!;
  assert.match(msg.text, /start the selected work on the card/i);
  assert.ok(!msg.failed);
  const [original] = permitAsks();
  assert.equal(original.tool, 'handoff_work');
  removeHandoff(original.id);
  assert.equal(permitAsks().length, 0);
  const { GET } = await import('../src/routes/api/permits/+server.ts');
  const stream = (await GET()).body!.getReader();
  const entry = await stream.read();
  const hud = JSON.parse(new TextDecoder().decode(entry.value).slice(6));
  const { hudCounts } = await import('#lib/chats/hud.ts');
  assert.equal(hudCounts([], hud).decisions, 1);
  assert.equal(hud[0].id, original.id);
  assert.equal(hud[0].tool, 'handoff_work');
  await stream.cancel();
  const [card] = permitAsks();
  assert.equal(card.id, original.id);
  assert.notEqual(card.code, original.code);
  assert.equal(await answerHandoff(original.id, original.code, false), false);
  assert.match((await proposalNotes((await memory()).db, id)).join(), /waiting/);
  assert.deepEqual(
    await Promise.all([
      answerHandoff(card.id, card.code, false),
      answerHandoff(card.id, card.code, false)
    ]).then((r) => r.sort()),
    ['declined', false]
  );
  assert.match((await proposalNotes((await memory()).db, id)).join(), /declined/);
  assert.match((await getChat(id))!.messages[0].trail!.cardActions![0].text, /dismissed/);
  await restoreHandoffs();
  assert.equal(permitAsks().length, 0);
});
test('provider worker requests resolve only against available profiles and valid model choices', async () => {
  const { resolveWorker, workerSpec } = await import('#lib/server/workflows/spec.ts');
  const agents: import('@uuli/contract').AgentDefinition[] = [];
  const opus = { provider: 'claude', model: 'opus', reasoning: 'high', mode: 'auto' } as const;
  const profile = {
    id: 'private-profile',
    label: 'Profile',
    cli: 'claude' as const,
    models: [{ id: 'opus', efforts: ['high'], defaultEffort: 'high' }],
    saved: { model: '', effort: '' },
    inherited: { model: 'opus', effort: 'high' }
  };
  assert.match(
    resolveWorker(opus, [{ ...profile, signInId: 'expired' }], agents, true).problem!,
    /Sign in to Claude/
  );
  assert.match(resolveWorker(opus, [profile], agents, false).problem!, /Developer Mode/);
  for (const bad of [
    { model: 'unknown' },
    { reasoning: 'persistent' },
    { reasoning: 'other' },
    { agentId: 'builtin-builder' }
  ]) {
    assert.ok(resolveWorker({ ...opus, ...bad }, [profile], agents, true).problem);
  }
  assert.equal(agents.length, 0);
  const { agentId } = resolveWorker(opus, [profile], agents, true);
  assert.equal(agents.length, 1);
  assert.deepEqual(workerSpec(agentId, agents[0].target), opus);
  assert.equal(workerSpec('builtin-builder', agents[0].target), undefined);
  const agy = {
    ...profile,
    cli: 'agy' as const,
    models: [{ id: 'gemini-4-neon', efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high' }],
    inherited: { model: 'gemini-4-neon', effort: 'high' }
  };
  for (const reasoning of [undefined, 'high', 'xhigh']) {
    const selected = resolveWorker({ provider: 'agy', reasoning }, [agy], agents, false);
    assert.equal(
      agents.find((a) => a.id === selected.agentId)?.target.effort,
      reasoning ?? 'medium'
    );
  }
  for (const cli of ['ollama', 'lmstudio', 'grok', 'agy'] as const) {
    const connected = {
      ...profile,
      cli,
      models: [{ id: 'example', efforts: [], defaultEffort: '' }],
      inherited: { model: 'example', effort: '' }
    };
    const selected = resolveWorker({ provider: cli, model: 'example' }, [connected], agents, false);
    assert.equal(agents.find((a) => a.id === selected.agentId)?.target.cli, cli);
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
    assert.equal(
      await answerHandoff(
        ask.id,
        ask.code,
        approve,
        approve ? { ...choice, selected: [0] } : undefined
      ),
      approve ? 'stale' : 'declined'
    );
    if (approve) assert.equal(await answerHandoff(ask.id, ask.code, false), 'declined');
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
    const requestedPermissions = {
      autoSave: true,
      commands: true,
      commandPrefixes: ['node --test'],
      reason: 'Verify the orchard map.'
    };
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
                params: { name: 'handoff_work', arguments: { tasks, requestedPermissions } }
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
    assert.deepEqual(ask.chats?.proposedPermissions, requestedPermissions);
    assert.ok(
      await answerHandoff(ask.id, ask.code, true, {
        ...choice,
        worktrees: true,
        commands: true,
        autoSave: true
      })
    );
    await first;
    assert.match(response, /waiting for the user/);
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
      // The checkout survives for review, the worker's launch grants do not.
      assert.ok(!session.commandsFine);
      assert.equal(session.fileSaving, 'review');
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
  'Developer Mode handoffs and parallel launches in a disposable project',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { sessionOf, setPreset } = await import('../src/lib/server/live/session.ts');
    const { developerIdentity, folderKey } = await import('../src/lib/server/folder-defaults.ts');
    const { startChats, handoffRoster, handoffBrief } =
      await import('../src/lib/server/live/start-chats.ts');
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
    writeFileSync(
      join(agent.profileDir, 'models_cache.json'),
      JSON.stringify({
        models: [
          { slug: 'gpt-5.4', visibility: 'list', supported_reasoning_levels: [{ effort: 'xhigh' }] }
        ]
      })
    );
    const profile = idOf(agent);
    const settings = { ...access, agent, liveWrites: true };
    await mem.setSetting('access', settings);
    const folder = (await createFolder('Reviewed'))!.id;
    const project = '~/Code/reviewed';
    await mem.setSetting(folderKey(folder), {
      project,
      isolated: true,
      agentNotes: { 'builtin-builder': 'Keep the existing tree labels.' },
      choice: { profile, mode: 'auto' },
      developer: { scope: 'folder', identity: developerIdentity(folder, repo), connections: [] }
    });
    await t.test(
      'a chat without its own project uses its folder, including Developer Mode',
      async () => {
        const { destination } = await import('#lib/server/live/start-chats.ts');
        const { projectKey } = await import('#lib/server/folder-defaults.ts');
        const chat = (await createChat({ folder, title: 'Earlier chat' })).id;
        await mem.db.query('delete from settings where key=$1', [projectKey(chat)]);
        const source = crypto.randomUUID();
        await mem.db.query(
          "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Build a site')",
          [source, chat]
        );
        const where = await destination(chat, source);
        assert.equal(where?.project?.shown, project);
        assert.equal(where?.developer?.isolated, true);
        await mem.setSetting(projectKey(chat), '~/Code/missing');
        assert.equal(await destination(chat, source), undefined);
      }
    );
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
    assert.match((await handoffRoster(id))!, /Byte \(builtin-builder, build\)/);
    let calls = 0;
    const { workflowUsage } = await import('../src/lib/server/ai/ledger.ts');
    const { delegatedSavingAllowed, delegatedCommandAllowed } =
      await import('#lib/server/live/session.ts');
    const grants = new Set<string>();
    useCliRunner(
      fakeCli(() => {
        const usage = workflowUsage.getStore();
        if (usage?.taskId) {
          calls++;
          const s = usage.chatId && sessionOf(usage.chatId);
          if (
            s &&
            delegatedSavingAllowed(s) &&
            delegatedCommandAllowed(s, 'node --test') &&
            !delegatedCommandAllowed(s, 'npm test') &&
            !s.commandsFine &&
            !s.preset
          )
            grants.add(s.chat);
        }
        return { text: 'Ready.' };
      }).runner
    );
    try {
      await t.test(
        'reviewed specialists keep Ask and Plan on separate worktrees, including a provider override',
        async () => {
          const run = startChats(turn, tasks.slice(0, 2));
          await until(() => permitAsks().some((a) => !!a.chats));
          const ask = permitAsks().find((a) => a.chats)!;
          assert.equal(ask.chats!.developer, 'isolated');
          assert.ok(
            ask.chats!.specialists?.some((a) => a.id === 'builtin-builder'),
            'fixture roster includes builder'
          );
          const inline = ask.chats!.specialists!.find((a) => a.profile)!;
          assert.ok(inline);
          assert.equal(
            await answerHandoff(ask.id, ask.code, true, {
              ...choice,
              selected: [0, 1],
              developer: true,
              specialists: ['builtin-architect', 'builtin-builder'],
              overrides: ['', 'builtin-reviewer'],
              modes: ['ask', 'ask']
            }),
            false
          );
          assert.ok(
            await answerHandoff(ask.id, ask.code, true, {
              ...choice,
              selected: [0, 1],
              developer: true,
              specialists: ['builtin-architect', 'builtin-builder'],
              overrides: ['', inline.id],
              modes: ['plan', 'ask']
            })
          );
          const response = await run;
          assert.match(JSON.stringify(response), /waiting for the user/);
          await settled(id);
          const children = (await listChats()).filter((c) => c.context === 'handoff:' + id);
          assert.equal(children.length, 2);
          const checkouts = new Set([source.session.folder]);
          for (const child of children) {
            if (child.title === tasks[1].title) {
              assert.equal(child.agentId, 'builtin-builder');
              assert.match(
                (await handoffBrief(child.id, id))!,
                /Byte[\s\S]+Keep the existing tree labels.[\s\S]+hedge/
              );
              assert.equal(await handoffBrief(child.id, 'another-parent'), undefined);
            }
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
        }
      );
      await t.test('one reviewed batch carries five plans into five isolated builds', async () => {
        turn.canStartChats = true;
        const roster = await handoffRoster(id, 'Have @Leo plan then @Byte build.');
        assert.match(roster!, /Referenced in this message: .*builtin-architect.*builtin-builder/);
        const chain = [
          {
            agentId: 'builtin-architect',
            role: 'plan',
            goal: 'Plan the label',
            workspace: 'new_worktree',
            gate: 'auto',
            mode: 'plan'
          },
          {
            agentId: 'builtin-builder',
            role: 'build',
            goal: 'Make the label',
            workspace: 'shared_worktree',
            gate: 'auto',
            mode: 'ask'
          }
        ] as const;
        const items = Array.from({ length: 5 }, (_, i) => ({
          title: 'Tree ' + i,
          brief: 'Label ' + i,
          chain:
            i === 0
              ? [
                  {
                    ...chain[0],
                    agentId: undefined,
                    provider: 'codex' as const,
                    model: 'gpt-5.4',
                    reasoning: 'xhigh'
                  },
                  chain[1]
                ]
              : [...chain]
        }));
        const proposed = { autoSave: false, commands: true, commandPrefixes: ['npm test'] };
        const launch = startChats(turn, items, undefined, proposed);
        await until(() => permitAsks().some((a) => !!a.chats));
        const card = permitAsks().find((a) => a.chats)!;
        assert.deepEqual(card.chats?.proposedPermissions, proposed);
        const selected = items.map((_, i) => i);
        const review = (chains: unknown) =>
          answerHandoff(card.id, card.code, true, {
            ...choice,
            selected,
            developer: true,
            commands: true,
            autoSave: true,
            commandPrefixes: ['node --test'],
            chains
          });
        assert.equal(await review([]), false);
        assert.equal(
          await review(items.map(() => [chain[0], { ...chain[1], agentId: 'inline-0' }])),
          false
        );
        const generic = card.chats!.tasks[0].chain![0].agentId;
        assert.deepEqual(card.chats!.specialists!.find((a) => a.id === generic)?.spec, {
          provider: 'codex',
          model: 'gpt-5.4',
          reasoning: 'xhigh',
          mode: 'plan'
        });
        assert.equal(
          await review(
            items.map((_, i) =>
              i === 0
                ? [{ ...chain[0], agentId: generic }, chain[1]]
                : i === 1
                  ? [
                      { ...chain[0], mode: 'ask' },
                      { ...chain[1], mode: 'auto' }
                    ]
                  : chain
            )
          ),
          'started'
        );
        assert.match(JSON.stringify(await launch), /waiting for the user/);
        const read = async () =>
          (
            await mem.db.query<{
              run_id: string;
              batch_id: string;
              status: string;
              stage_id: string;
              brief: string;
              child_chat_id: string;
            }>(
              "select t.run_id,r.batch_id,t.status,t.stage_id,t.brief,t.child_chat_id from workflow_tasks t join workflow_runs r on t.run_id=r.id where r.parent_chat_id=$1 and t.stage_id like 'chain-%' order by r.id,t.stage_id",
              [id]
            )
          ).rows;
        let rows = await read();
        for (
          let i = 0;
          i < 400 && rows.some((r) => ['running', 'queued'].includes(r.status));
          i++
        ) {
          await delay(50);
          rows = await read();
        }
        assert.deepEqual(
          rows.map((r) => r.status),
          Array(10).fill('completed')
        );
        assert.equal(new Set(rows.map((r) => r.batch_id)).size, 1);
        assert.equal(new Set(rows.map((r) => r.run_id)).size, 5);
        // Four Plan stages stay read-only. Ask and Auto both stay within the reviewed prefixes.
        assert.equal(grants.size, 6);
        assert.ok(
          rows.filter((r) => r.stage_id === 'chain-2').every((r) => grants.has(r.child_chat_id))
        );
        const snapshots = await mem.db.query<{
          stages: import('#lib/server/workflows/engine.ts').Step[];
        }>('select stages from workflow_runs where batch_id=$1', [rows[0].batch_id]);
        for (const { stages } of snapshots.rows) {
          assert.equal(stages.length, 2);
          for (const step of stages) {
            assert.ok(step.permissions?.autoSave && step.permissions.commands);
            assert.deepEqual(step.permissions.commandPrefixes, ['node --test']);
          }
        }
        const { treeKey } = await import('../src/lib/server/folder-defaults.ts');
        const trees = await Promise.all(
          rows.map(
            async (r) =>
              (await mem.getSetting<{ folder: string }>(treeKey(r.child_chat_id)))?.folder
          )
        );
        assert.equal(new Set(trees).size, 5);
        for (let i = 1; i < 10; i += 2) {
          assert.ok(trees[i]);
          assert.equal(trees[i], trees[i - 1]);
          assert.equal(sessionOf(rows[i - 1].child_chat_id), null);
          const session = sessionOf(rows[i].child_chat_id)!;
          assert.equal(session?.worktree?.folder, trees[i]);
          assert.ok(
            !delegatedSavingAllowed(session) && !delegatedCommandAllowed(session, 'node --test')
          );
          assert.match(rows[i].brief, /Ready/);
        }
        const { sidebarRuns } = await import('#lib/server/workflows/sidebar.ts');
        const sidebar = await sidebarRuns(
          mem.db,
          { active: 0, limit: 4, perFolder: new Map() },
          null
        );
        const mixed = sidebar.find((r) => r.parent === id && r.title === 'Tree 0')!;
        assert.equal(mixed.stages[0].spec?.provider, 'codex');
        assert.equal(mixed.stages[0].attempts[0].spec?.reasoning, 'xhigh');
        assert.equal(mixed.stages[1].spec, undefined);
        const child = await getChat(mixed.stages[1].children[0]);
        const incoming = child?.messages.find((m) => m.trail?.handoff)?.trail?.handoff;
        assert.equal(incoming?.fromAgent?.spec?.model, 'gpt-5.4');
        assert.equal(incoming?.toAgent.name, 'Byte');
        assert.equal(calls, 12);
      });
      await t.test(
        'a reviewed preview can continue only a finished checkout in this chat',
        async () => {
          const { shareableCheckout } = await import('#lib/server/workflows/handoff.ts');
          const row = (
            await mem.db.query<{ id: string; child_chat_id: string }>(
              "select t.id,t.child_chat_id from workflow_tasks t join workflow_runs r on r.id=t.run_id where r.parent_chat_id=$1 and t.status='completed' and t.workspace ? 'checkout' order by t.started_at limit 1",
              [id]
            )
          ).rows[0];
          assert.ok(row);
          const tree = sessionOf(row.child_chat_id)!.worktree!;
          assert.equal(await shareableCheckout('another', row.id, repo), undefined);
          assert.equal(await shareableCheckout(id, row.id, home), undefined);
          assert.equal((await shareableCheckout(id, row.id, repo))?.folder, tree.folder);
          let instructions = '';
          useCliRunner(
            fakeCli((run) => {
              if (workflowUsage.getStore()?.taskId)
                instructions = JSON.stringify([run.input, run.args, run.chatInput?.system]);
              return { text: 'Ready.' };
            }).runner
          );
          turn.canStartChats = true;
          const launch = startChats(turn, [
            {
              title: 'Review orchard',
              brief: 'Prepare the orchard preview.',
              agentId: 'builtin-builder',
              sourceTask: row.id,
              preview: true
            }
          ]);
          await until(() => permitAsks().some((a) => !!a.chats));
          const card = permitAsks().find((a) => a.chats)!;
          assert.equal(card.chats!.tasks[0].sharedBranch, tree.branch);
          assert.equal(card.chats!.tasks[0].preview, true);
          assert.equal(instructions, '');
          assert.ok(
            await answerHandoff(card.id, card.code, true, {
              ...choice,
              selected: [0],
              developer: true,
              specialists: ['builtin-builder'],
              modes: ['auto']
            })
          );
          assert.match(JSON.stringify(await launch), /waiting for the user/);
          await until(() => !!instructions);
          const next = (await listChats()).find((c) => c.title === 'Review orchard')!;
          assert.equal(sessionOf(next.id)?.worktree?.folder, tree.folder);
          assert.match(instructions, /Use dev_server start/);
          assert.doesNotMatch(instructions, /Inspect existing previews only/);
          // Finish the preview and its tool-free summary before replacing the fake
          // provider with the next test's parent-only handoff handler.
          await until((await import('#lib/server/workflows/runtime.ts')).queueIdle);

          const { proposePreview, workflowResults } =
            await import('#lib/server/workflows/results.ts');
          const summary = (
            await mem.db.query<{ id: string }>(
              `
            select m.id from chat_messages m join workflow_tasks t on t.id=$2
            where m.chat_id=$1 and exists(select 1 from jsonb_array_elements(m.trail->'runs') r where r->>'id'=t.run_id)
            limit 1`,
              [id, row.id]
            )
          ).rows[0];
          assert.ok(summary);
          assert.equal(await proposePreview(id, summary.id, row.id), 'unavailable');
          for (const name of ['index.html', 'style.css', 'app.js'])
            writeFileSync(join(tree.folder, name), '');
          await mem.db.query(
            "update workflow_tasks set receipt=jsonb_set(receipt,'{changedFiles}',$2) where id=$1",
            [
              row.id,
              JSON.stringify(['index.html', 'style.css', 'app.js'].map((path) => ({ path })))
            ]
          );
          assert.ok(
            (await workflowResults(id, summary.id)).find((r) => r.task === row.id)?.copy?.app
          );
          const { controlPreview } = await import('#lib/server/live/result-preview.ts');
          const direct = (action: 'preview' | 'restart' | 'stop', control?: string) =>
            controlPreview(id, summary.id, row.id, action, control);
          const current = async () =>
            (await workflowResults(id, summary.id)).find((r) => r.task === row.id)?.copy;
          const count = (await listChats()).length;
          const parentSession = sessionOf(id)?.id;
          instructions = '';
          assert.equal(
            await controlPreview('another', summary.id, row.id, 'preview'),
            'unavailable'
          );
          const first = direct('preview');
          assert.equal(await direct('preview'), 'busy');
          assert.equal(await first, 'ready');
          const started = await current();
          assert.ok(started?.control && started.preview);
          assert.equal(await direct('preview'), 'ready');
          assert.equal((await current())?.preview, started.preview);
          assert.equal(
            await controlPreview('another', summary.id, row.id, 'stop', started.control),
            'unavailable'
          );
          assert.equal(await direct('restart', started.control), 'ready');
          const restarted = await current();
          assert.ok(restarted?.control && restarted.preview);
          assert.notEqual(restarted.control, started.control);
          assert.equal(await direct('stop', started.control), 'unavailable');
          assert.equal(await direct('stop', restarted.control), 'stopped');
          assert.equal((await current())?.preview, undefined);
          writeFileSync(
            join(tree.folder, 'package.json'),
            JSON.stringify({ scripts: { 'dev:app': 'node serve.cjs' } })
          );
          assert.equal(await direct('preview'), 'unsupported');
          assert.equal((await current())?.control, undefined);
          assert.equal((await listChats()).length, count);
          assert.equal(sessionOf(id)?.id, parentSession);
          assert.equal(instructions, '');
          assert.equal(permitAsks().length, 0);
          assert.equal(await proposePreview('another', summary.id, row.id), 'unavailable');
          assert.equal(await proposePreview(id, summary.id, row.id), 'waiting');
          assert.equal(await proposePreview(id, summary.id, row.id), 'waiting');
          const proposals = permitAsks().filter((a) => a.chats?.tasks[0].preview);
          assert.equal(proposals.length, 1);
          const proposal = proposals[0];
          const picked = proposal.chats!.tasks[0];
          assert.equal(picked.sharedBranch, tree.branch);
          assert.equal(picked.sourceTask, row.id);
          instructions = '';
          assert.equal(
            await answerHandoff(proposal.id, proposal.code, true, {
              ...choice,
              selected: [0],
              developer: true,
              specialists: [picked.agentId],
              modes: ['approve']
            }),
            'started'
          );
          await until(() => !!instructions);
          assert.match(instructions, /Use dev_server start/);
          const previewChat = (await listChats()).find((c) => c.title === picked.title)!;
          const { effectiveSession } = await import('#lib/server/live/mode.ts');
          const session = await effectiveSession(previewChat.id);
          assert.equal(session?.folder, tree.folder);
          assert.ok(session?.commandsFine);
          await until((await import('#lib/server/workflows/runtime.ts')).queueIdle);
          if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
            const { supervise, previewRows, stopPreview } =
              await import('#lib/server/live/dev-server.ts');
            writeFileSync(
              join(tree.folder, 'index.html'),
              '<link rel="stylesheet" href="style.css"><button>Sum</button><script type="module" src="app.js"></script>'
            );
            writeFileSync(join(tree.folder, 'style.css'), 'button{font-size:32px}');
            writeFileSync(
              join(tree.folder, 'app.js'),
              'document.querySelector("button").onclick=e=>e.target.textContent=2+3'
            );
            writeFileSync(
              join(tree.folder, 'serve.cjs'),
              `
              const files={'/':['index.html','text/html'],'/style.css':['style.css','text/css'],'/app.js':['app.js','text/javascript']};
              require('node:http').createServer((req,res)=>{
                if(!Object.hasOwn(files,req.url)) return res.writeHead(404).end();
                const [file,type]=files[req.url];
                res.writeHead(200,{'content-type':type}).end(require('node:fs').readFileSync(file));
              }).listen(0,'127.0.0.1');`
            );
            const server = supervise(session, {
              port: 0,
              dynamic: true,
              command: 'node serve.cjs'
            });
            try {
              await until(
                () =>
                  !!server.exit || previewRows().some((p) => p.ready && p.session === session.id)
              );
              const result = (await workflowResults(id, summary.id)).find((r) => r.task === row.id);
              assert.ok(result?.copy?.preview, server.exit);
              assert.equal(await proposePreview(id, summary.id, row.id), 'ready');
              const { chromium } = await import('playwright-core');
              const browser = await chromium.launch({
                executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
              });
              try {
                const page = await browser.newPage();
                await page.goto(result.copy.preview);
                const button = page.getByRole('button');
                assert.equal(await button.evaluate((el) => getComputedStyle(el).fontSize), '32px');
                await button.click();
                assert.equal(await button.textContent(), '5');
              } finally {
                await browser.close();
              }
            } finally {
              await stopPreview(session.id);
              await server.done;
            }
          }
        }
      );
      await t.test(
        'a Plan parent can propose a named Developer Mode worker, and declining runs only the parent',
        async () => {
          const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
          const parent = (await createChat({ folder, title: 'Plan' })).id;
          await mem.setSetting(chatChoiceKey(parent), { profile, mode: 'plan' });
          assert.ok((await beginWork(parent, repo, 'local', undefined, false)).ok);
          let response = '';
          let instructions = '';
          const pretend = fakeCli(async (run) => {
            instructions = JSON.stringify([run.input, run.args, run.chatInput?.system]);
            const reply = await handleLocalMcp(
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
                  params: {
                    name: 'handoff_work',
                    arguments: { tasks: [{ ...tasks[2], agentId: 'builtin-builder' }] }
                  }
                })
              })
            );
            response = await reply.text();
            return { text: 'Ready.' };
          });
          useCliRunner(pretend.runner);
          const answer = say(parent, 'Ask Byte to check the drip timer in a separate chat.');
          await until(() => !!response || permitAsks().some((a) => !!a.chats));
          const card = permitAsks().find((a) => a.chats);
          assert.ok(card, response);
          assert.equal(card.chats?.developer, 'isolated');
          assert.equal(card.chats?.tasks[0].agentId, 'builtin-builder');
          assert.ok(await answerHandoff(card.id, card.code, false));
          await answer;
          assert.equal(pretend.runs.length, 1);
          assert.ok(instructions.includes('handoff_work'), 'handoff_work');
          assert.ok(instructions.includes('handoff_status'), 'handoff_status');
          assert.match(
            instructions,
            /requestedPermissions in handoff_work: autoSave.+commandPrefixes/
          );
          assert.match(instructions, /Only the user can grant them on the launch card/);
          assert.ok(instructions.includes('builtin-builder'), 'builtin-builder');
          assert.doesNotMatch(instructions, /Keep the existing tree labels/);
          assert.ok(!(await listChats()).some((c) => c.context === 'handoff:' + parent));
        }
      );
      await t.test(
        'mode changes cover queued and running builders and keep the reviewed checkout',
        async () => {
          const { launchParallel } = await import('../src/lib/server/workflows/parallel.ts');
          const { launchRevision } = await import('../src/lib/server/workflows/library.ts');
          const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
          const { catalog } = await import('../src/lib/server/chat-models.ts');
          const { drain, queueIdle } = await import('../src/lib/server/workflows/runtime.ts');
          const { modeScope } = await import('../src/lib/server/live/mode.ts');
          const { forMode, recheckSession, setNativeWork, watchGrant } =
            await import('../src/lib/server/live/session.ts');
          const { POST } = await import('../src/routes/api/agents/+server.ts');
          const { POST: changeChat } = await import('../src/routes/api/chat-models/+server.ts');
          const request = <T>(body: unknown) =>
            ({
              request: new Request('http://localhost/api/agents', {
                method: 'POST',
                body: JSON.stringify(body)
              })
            }) as T;
          const { profiles } = await catalog();
          const agents = starterAgents([{ profileId: profile, cli: 'codex', mode: 'plan' }], 'now');
          const revision = launchRevision([], agents, {
            'builtin-builder': 'Keep the existing tree labels.'
          });
          const saved = await mem.getSetting<Record<string, unknown>>(folderKey(folder));
          const hold = Promise.withResolvers<void>();
          const restarted = Promise.withResolvers<void>();
          const active: string[] = [];
          useCliRunner(
            fakeCli(async () => {
              const usage = workflowUsage.getStore();
              if (usage?.taskId) {
                active.push(usage.chatId!);
                if (active.length === 1) await hold.promise;
                else if (usage.chatId === active[0]) await restarted.promise;
              }
              return { text: 'Ready.' };
            }).runner
          );
          try {
            await mem.setSetting(folderKey(folder), { ...saved, maxConcurrentWorkers: 1 });
            const { batch } = await launchParallel(
              {
                folder,
                project,
                revision,
                tasks: ['Irrigation', 'Labels'].map((goal) => ({
                  goal,
                  agentId: 'builtin-builder',
                  workspace: 'new_worktree',
                  mode: 'ask'
                }))
              },
              agents,
              profiles
            );
            const update = (mode: string, extra = {}) =>
              POST(request({ action: 'set_mode', batchId: batch, mode, ...extra }));
            await assert.rejects(update('other'), { status: 400 });
            await assert.rejects(update('auto', { runId: 'conflict' }), { status: 400 });
            await mem.setSetting(folderKey(folder), { ...saved, developer: undefined });
            await assert.rejects(update('auto'), { status: 409 });
            await mem.setSetting(folderKey(folder), { ...saved, maxConcurrentWorkers: 1 });
            await drain();
            await until(() => active.length === 1);
            const chat = active[0];
            const snapshot = forMode(sessionOf(chat), 'ask', profile)!;
            const reviewed = await modeScope(chat);
            const pick = (mode: string, scope: unknown) =>
              changeChat(request({ chat, choice: { profile, mode }, reviewed: scope }));
            await assert.rejects(pick('auto', { ...reviewed, session: 'unrelated' }), {
              status: 409
            });
            await pick('edits', reviewed);
            assert.equal(recheckSession(chat, snapshot)?.fileSaving, 'auto');
            assert.ok(!recheckSession(chat, snapshot)?.commandsFine);
            assert.equal((await (await update('auto')).json()).count, 2);
            const targets = await mem.db.query<{
              run: string;
              mode: string;
              stored: string;
              status: string;
            }>(
              `select r.id as run, t.status, t.target->>'mode' as mode, r.stages->0->'workers'->0->'target'->>'mode' as stored
            from workflow_tasks t join workflow_runs r on r.id=t.run_id where r.batch_id=$1 order by t.status`,
              [batch]
            );
            assert.deepEqual(
              targets.rows.map((r) => r.status),
              ['queued', 'running']
            );
            assert.ok(targets.rows.every((r) => r.stored === 'auto' && r.mode === 'auto'));
            assert.ok(recheckSession(chat, snapshot)?.commandsFine);
            assert.equal(sessionOf(chat)?.id, snapshot.id);
            await pick('ask', reviewed);
            assert.ok(!recheckSession(chat, snapshot)?.commandsFine);
            assert.equal(sessionOf(chat)?.preset, undefined);
            const runId = targets.rows[1].run;
            await POST(request({ action: 'set_mode', runId, mode: 'auto', restart: true }));
            hold.resolve();
            await until(() => active.filter((id) => id === chat).length === 2);
            const resumed = sessionOf(chat)!;
            assert.equal(resumed.id, snapshot.id);
            assert.equal(resumed.worktree?.folder, snapshot.worktree?.folder);
            assert.equal(resumed.preset?.mode, 'auto');
            assert.ok(setNativeWork(resumed, { root: 'fixture', connections: [] }));
            let revoked = false;
            const release = watchGrant(
              chat,
              () => !!sessionOf(chat)?.preset?.native,
              () => (revoked = true)
            );
            try {
              await POST(request({ action: 'set_mode', runId, mode: 'ask' }));
              assert.equal(revoked, true);
              assert.equal(sessionOf(chat)?.preset, undefined);
            } finally {
              release();
            }
            restarted.resolve();
            await until(queueIdle);
            assert.equal(active.length, 3);
            assert.equal(sessionOf(active.find((id) => id !== chat)!)?.preset?.mode, 'auto');
            const stopped = await mem.db.query<{ status: string }>(
              'select status from workflow_runs where id=$1',
              [runId]
            );
            assert.equal(stopped.rows[0].status, 'interrupted');
          } finally {
            hold.resolve();
            restarted.resolve();
            await mem.setSetting(folderKey(folder), saved);
          }
        }
      );
      await t.test(
        'direct launch validates named agents and shares only the selected checkouts',
        async () => {
          useCliRunner(
            fakeCli(() => {
              if (workflowUsage.getStore()?.taskId) calls++;
              return { text: 'Ready.' };
            }).runner
          );
          const { launchParallel } = await import('../src/lib/server/workflows/parallel.ts');
          const { launchRevision } = await import('../src/lib/server/workflows/library.ts');
          const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
          const { catalog } = await import('../src/lib/server/chat-models.ts');
          const { drain } = await import('../src/lib/server/workflows/runtime.ts');
          const { branchChoices } = await import('../src/lib/server/live/worktree.ts');
          const { profiles } = await catalog();
          const agents = starterAgents([{ profileId: profile, cli: 'codex', mode: 'plan' }], 'now');
          const revision = launchRevision([], agents, {
            'builtin-builder': 'Keep the existing tree labels.'
          });
          const branch = (await branchChoices(project)).find((b) => b.ref === 'refs/heads/main')!;
          assert.ok(branch);
          const row = {
            agentId: 'builtin-builder',
            goal: 'Check soil',
            workspace: 'shared_worktree',
            mode: 'ask'
          };
          const input = {
            project,
            folder,
            revision,
            tasks: [
              row,
              { ...row, goal: 'Check water', mode: 'plan' },
              { ...row, goal: 'Check fences', workspace: 'new_worktree', mode: 'auto' },
              {
                ...row,
                goal: 'Check tools',
                workspace: 'attach_pr_or_branch',
                branch: branch.ref + '@' + branch.sha
              }
            ]
          };
          for (const invalid of [
            { revision: 'obsolete' },
            { tasks: [row, { ...row, agentId: 'not-available' }] },
            { tasks: [{ ...row, workspace: 'attach_pr_or_branch', branch: 'main' }] },
            { tasks: [{ ...row, branch: 'main' }] }
          ])
            await assert.rejects(launchParallel({ ...input, ...invalid }, agents, profiles));
          const { parent } = await launchParallel(input, agents, profiles);
          assert.equal(calls, 12, 'no planning turn');
          await drain();
          const progress = () =>
            mem.db.query<{
              status: string;
              goal: string;
              agent_id: string;
              checkout: string;
              brief: string;
              receipt: unknown;
            }>(
              "select t.goal,t.agent_id,t.status,t.workspace->>'checkout' as checkout,t.brief,t.receipt from workflow_tasks t join workflow_runs r on t.run_id=r.id where r.parent_chat_id=$1 order by goal",
              [parent]
            );
          for (let i = 0; i < 500; i++) {
            if ((await progress()).rows.every((t) => !['queued', 'running'].includes(t.status)))
              break;
            await delay(10);
          }
          const rows = (await progress()).rows;
          assert.equal(rows.length, 4);
          assert.ok(
            rows.every(
              (t) =>
                t.status === 'completed' &&
                t.agent_id === 'builtin-builder' &&
                t.brief.includes('Keep the existing tree labels.')
            ),
            JSON.stringify(rows)
          );
          assert.equal(
            rows.find((t) => t.goal === 'Check soil')!.checkout,
            rows.find((t) => t.goal === 'Check water')!.checkout
          );
          assert.equal(new Set(rows.map((t) => t.checkout)).size, 3);
          assert.equal(calls, 16);
          const parallel = (await listChats()).filter((c) => c.context === 'handoff:' + parent);
          assert.equal(parallel.length, 4);
          assert.ok(parallel.every((c) => c.agentId === 'builtin-builder'));
          const { chatPrompt } = await import('../src/lib/server/ask.ts');
          const prompt = await chatPrompt({
            chat: parallel[0].id,
            context: 'handoff:' + parent,
            question: 'What is next?'
          });
          assert.match(prompt.system, /Byte[\s\S]+Keep the existing tree labels.[\s\S]+Check /);
          assert.doesNotMatch(prompt.system, /Scout|Mira/);
          await mem.setSetting(folderKey(folder), {
            project,
            isolated: true,
            agentNotes: { 'builtin-builder': 'Keep the existing tree labels.' }
          });
          await assert.rejects(launchParallel(input, agents, profiles));
        }
      );
      await t.test(
        'an ad hoc worker runs once with its reviewed model and appears in Activity',
        async () => {
          const spec = {
            provider: 'codex',
            model: 'gpt-5.4',
            reasoning: 'xhigh',
            mode: 'plan'
          } as const;
          turn.canStartChats = true;
          const request = { title: 'Orchard benchmark', brief: 'Review row yields.' };
          for (const invalid of [
            { ...spec, reasoning: 'nonexistent' },
            { ...spec, model: 'other' },
            { provider: 'claude' as const }
          ]) {
            const rejected = await startChats(turn, [{ ...request, ...invalid }]);
            assert.ok(rejected.refused);
            assert.equal(permitAsks().length, 0);
          }
          const proposed = await startChats(turn, [{ ...request, ...spec }]);
          assert.equal(proposed.waiting, true);
          const [card] = permitAsks();
          const key = card.chats!.tasks[0].agentId!;
          assert.deepEqual(card.chats!.specialists!.find((a) => a.id === key)?.spec, spec);
          const { POST } = await import('../src/routes/api/permits/[id]/+server.ts');
          const result = await POST({
            params: { id: card.id },
            request: new Request('http://localhost/api/permits/' + card.id, {
              method: 'POST',
              body: JSON.stringify({
                code: card.code,
                allow: true,
                selection: { ...choice, selected: [0], specialists: [key], modes: ['plan'] }
              })
            })
          } as Parameters<typeof POST>[0]);
          assert.equal((await result.json()).outcome, 'started');
          const { queueIdle } = await import('#lib/server/workflows/runtime.ts');
          await until(queueIdle);
          const { GET } = await import('../src/routes/api/agents/+server.ts');
          const activity = await GET({
            url: new URL('http://localhost/api/agents?parent=' + id)
          } as Parameters<typeof GET>[0]);
          const ticket = (await activity.json()).find(
            (t: { title: string }) => t.title === request.title
          );
          assert.deepEqual(ticket.spec, spec);
          assert.equal(ticket.status, 'completed');
          assert.doesNotMatch(JSON.stringify(ticket), /profileId|private-profile/);
          const selected = await mem.getSetting(chatChoiceKey(ticket.child));
          assert.deepEqual(selected, {
            profile,
            mode: 'plan',
            override: { model: 'gpt-5.4', effort: 'xhigh' }
          });
          assert.equal(calls, 17);
        }
      );
    } finally {
      process.env.PATH = oldPath;
      closeTurn(turn);
      await mem.setSetting('access', access);
    }
  }
);
