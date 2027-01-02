import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { test, after } from 'node:test';
import { useEmbedder, useReactor } from '@uuli/models';
import { axis } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';
import { fakeCli } from './fake-cli.ts';

useThrowawayHome('chat-models', { scan: true });
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
mkdirSync(bin);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
delete process.env.XAI_API_KEY;
for (const name of ['claude', 'codex', 'grok']) writeFileSync(join(bin, name), '', { mode: 0o700 });
function profile(name: string, files: Record<string, unknown>) {
  const dir = join(home, '.' + name);
  mkdirSync(dir);
  for (const [key, value] of Object.entries(files))
    writeFileSync(join(dir, key), typeof value === 'string' ? value : JSON.stringify(value));
  return dir;
}
const claude = profile('claude', {
  'settings.json': { model: 'opus', effortLevel: 'high', env: { PRIVATE: 'fixture' } }
});
const other = profile('claude-work', { 'settings.json': { model: 'sonnet' } });
profile('claude-unconnected', { 'settings.json': {} });
const codex = profile('codex', {
  'config.toml': 'model = "example"\nmodel_reasoning_effort = "medium"',
  'models_cache.json': {
    models: [
      {
        slug: 'example',
        visibility: 'list',
        supported_reasoning_levels: [
          { effort: 'medium' },
          { effort: 'xhigh' },
          { effort: 'persistent' }
        ],
        default_reasoning_level: 'medium'
      },
      {
        slug: 'second',
        visibility: 'list',
        supported_reasoning_levels: [{ effort: 'low' }],
        default_reasoning_level: 'low'
      },
      { slug: 'internal', visibility: 'hide' }
    ]
  }
});
const grok = profile('grok-work', {
  'auth.json': { fixture: { expires_at: '2099-01-01T00:00:00Z' } },
  'config.toml': 'model="example-grok"',
  'models_cache.json': {
    models: {
      g: {
        info: {
          id: 'example-grok',
          hidden: false,
          supports_reasoning_effort: true,
          reasoning_efforts: [{ value: 'high' }]
        },
        api_key: 'fixture'
      }
    }
  }
});
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { catalog, chatTarget, chatChoiceKey, modelOptions, validChoice } =
  await import('../src/lib/server/chat-models.ts');
const { withChatTarget, chatAccess } = await import('../src/lib/server/chat-context.ts');
const { fullTextAllowed } = await import('../src/lib/server/mcp-grants.ts');
const { POST } = await import('../src/routes/api/chat-models/+server.ts');
const create = await import('../src/routes/api/chats/+server.ts');
const { createChat, deleteChat, say } = await import('../src/lib/server/chats.ts');
const mem = await memory();
const access = {
  agent: { cli: 'claude' as const, profileDir: claude },
  sources: {},
  folders: [],
  aiReadsText: true,
  agentTools: true
};
await mem.setSetting('access', access);
for (const [cli, dir] of [
  ['claude', other],
  ['codex', codex],
  ['grok', grok]
])
  await mem.setSetting('dev-ai:' + cli + ':' + dir, true);
const send = (body: unknown) => ({
  request: new Request('http://localhost/api/chat-models', {
    method: 'POST',
    body: JSON.stringify(body)
  })
});
const save = (body: unknown) => POST(send(body) as Parameters<typeof POST>[0]);
const fake = fakeCli(() => ({ text: 'Done.' }));
useCliRunner(fake.runner);
useEmbedder(async (texts) => texts.map(() => axis(0)));
useReactor(async () => null);
after(() => {
  useCliRunner(null);
  useEmbedder(null);
  useReactor(null);
});
test('Ask Uuli chooses the lowest supported effort independently and respects a pinned login', async () => {
  const { askSettings, saveAskSettings, askTarget, askLevels } =
    await import('../src/lib/server/ask-provider.ts');
  const { pillAsk } = await import('../src/lib/server/pill.ts');
  const available = await askSettings();
  const selected = available.profiles.find((p) => p.cli === 'codex')!;
  assert.equal((await askTarget())?.effort, 'low');
  assert.deepEqual(
    askLevels({
      cli: 'codex',
      inherited: { model: 'a', effort: 'high' },
      models: [
        {
          id: 'a',
          defaultEffort: 'high',
          efforts: ['high', 'persistent', 'low', 'minimal', 'none']
        }
      ]
    }),
    ['none', 'minimal', 'low', 'high']
  );
  assert.equal(await saveAskSettings(selected.id, 'persistent'), false);
  assert.equal(await saveAskSettings('unknown', ''), false);
  assert.equal(await saveAskSettings(selected.id, ''), true);
  assert.equal((await askTarget())?.effort, 'medium');
  assert.equal(await saveAskSettings(selected.id, 'xhigh'), true);
  const answer = fakeCli(() => ({ value: { text: 'Mango' } }));
  useCliRunner(answer.runner);
  try {
    await pillAsk('ask', { app: 'Notes', bundle: 'example.notes' }, 'Name a yellow fruit', []);
    assert.equal(answer.runs[0]?.cli, 'codex');
    assert.ok(answer.runs[0].args.includes('model_reasoning_effort="xhigh"'));
    assert.equal((await chatTarget('independent'))?.agent.cli, 'claude');
    assert.equal((await chatTarget('independent'))?.effort, 'high');
    await mem.setSetting('dev-ai:codex:' + codex, false);
    const missing = await pillAsk('ask', { app: 'Notes', bundle: 'example.notes' }, 'Another?', []);
    assert.ok('error' in missing);
    assert.equal(answer.runs.length, 1);
  } finally {
    await mem.setSetting('dev-ai:codex:' + codex, true);
    await saveAskSettings('', '');
    useCliRunner(fake.runner);
  }
});

test('worktree settings are independent of the folder path, copied on creation and optional on moves', async () => {
  const { createFolder, moveChats, deleteFolder } =
    await import('../src/lib/server/chat-folders.ts');
  const { folderDefaults, saveDefaults, isolateByDefault, isolationKey, workDefault, treeKey } =
    await import('../src/lib/server/folder-defaults.ts');
  const parent = (await createFolder('Code'))!.id;
  const nested = (await createFolder('Docs', parent))!.id;
  const original = await createChat({ folder: parent });
  assert.equal(await isolateByDefault(original.id), false);
  assert.equal(await isolateByDefault(original.id, 'review'), true);
  assert.equal(await isolateByDefault(undefined, 'review'), true);
  await saveDefaults(parent, { isolated: true });
  const a = await createChat({ folder: parent });
  const b = await createChat({ folder: nested });
  assert.ok(await isolateByDefault(a.id));
  assert.equal(await isolateByDefault(b.id), false);
  await mem.setSetting(workDefault, true);
  assert.ok(await isolateByDefault(b.id));
  await saveDefaults(nested, { isolated: false });
  assert.deepEqual(await folderDefaults(nested), { isolated: false });
  const c = await createChat({ folder: nested });
  assert.equal(await isolateByDefault(c.id), false);
  await moveChats([a.id], nested);
  assert.ok(await isolateByDefault(a.id));
  await moveChats([a.id, b.id], nested, { isolated: false });
  assert.equal(await isolateByDefault(a.id), false);
  assert.equal(await isolateByDefault(b.id), false);
  await assert.rejects(moveChats([c.id], nested, { isolated: true }), { status: 409 });
  await assert.rejects(saveDefaults(parent, { isolated: 'true' }), { status: 400 });
  await saveDefaults(nested, {});
  assert.deepEqual(await folderDefaults(nested), {});
  assert.equal(await isolateByDefault(c.id), false);
  await mem.setSetting(treeKey(c.id), { branch: 'coast' });
  await deleteFolder(nested, { chats: 'delete' });
  assert.equal(await mem.getSetting(treeKey(c.id)), null);
  assert.equal(await mem.getSetting(isolationKey(c.id)), null);
  await deleteFolder(parent, { chats: 'delete' });
  await mem.setSetting(workDefault, false);
  assert.equal(await isolateByDefault(original.id, 'review'), false);
  assert.equal(await isolateByDefault(undefined, 'review'), false);
});

test('each nested folder keeps its own overrides and never borrows a parent profile', async () => {
  const { createFolder, moveFolder, deleteFolder } =
    await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults, projectKey } =
    await import('../src/lib/server/folder-defaults.ts');
  const parent = (await createFolder('Home'))!.id;
  const child = (await createFolder('Events', parent))!.id;
  const other = (await createFolder('School'))!.id;
  const profile = (await catalog()).profiles.find((p) => p.cli === 'codex')!.id;
  await saveDefaults(parent, { choice: { profile } });
  assert.equal((await chatTarget((await createChat({ folder: child })).id))?.agent.cli, 'claude');
  mkdirSync(join(home, 'Events'));
  const project = '~/Events';
  await saveDefaults(child, { project });
  await moveFolder(child, other);
  await deleteFolder(other, { chats: 'delete' });
  assert.deepEqual(await folderDefaults(parent), { choice: { profile } });
  assert.deepEqual(await folderDefaults(child), { project });
  const chat = await createChat({ folder: child });
  assert.equal(await mem.getSetting(projectKey(chat.id)), project);
  assert.equal((await chatTarget(chat.id))?.agent.cli, 'claude');
  await deleteFolder(parent);
  await deleteFolder(child, { chats: 'delete' });
});

test('folder settings are copied at creation, optional on moves and never grant access', async () => {
  const { createFolder, moveChats, deleteFolder, deleteChats } =
    await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults, projectKey, folderKey } =
    await import('../src/lib/server/folder-defaults.ts');
  const folder = (await createFolder('Kitchen'))!.id;
  const project = '~/Kitchen';
  mkdirSync(join(home, 'Kitchen'));
  const profile = (await catalog()).profiles.find((p) => p.cli === 'codex')!.id;
  const choice = { profile, override: { model: 'example', effort: 'xhigh' } };
  const original = await createChat({ folder });
  assert.equal((await chatTarget(original.id))?.agent.cli, 'claude');
  await assert.rejects(saveDefaults(folder, { project: '~/.codex' }), { status: 400 });
  await assert.rejects(saveDefaults(folder, { project: '~/missing' }), { status: 400 });
  await assert.rejects(
    saveDefaults(folder, { choice: { profile, override: { model: 'second', effort: 'max' } } }),
    { status: 400 }
  );
  await saveDefaults(folder, { choice, project });
  assert.deepEqual(await folderDefaults(folder), { choice, project });
  const created = await createChat({ folder });
  assert.equal((await chatTarget(created.id))?.effort, 'xhigh');
  assert.equal((await chatTarget(created.id))?.agent.cli, 'codex');
  assert.equal(await mem.getSetting(projectKey(created.id)), project);
  assert.deepEqual(await mem.getSetting('access'), access);
  const moved = await createChat({});
  const ids = [original.id, moved.id];
  await moveChats(ids, folder);
  assert.equal(await mem.getSetting(chatChoiceKey(moved.id)), null);
  await moveChats(ids, folder, { project });
  assert.equal(await mem.getSetting(projectKey(moved.id)), project);
  assert.equal(await mem.getSetting(chatChoiceKey(moved.id)), null);
  await moveChats(ids, folder, { choice: { profile, override: { model: 'example', effort: '' } } });
  assert.equal((await chatTarget(moved.id))?.effort, 'medium');
  await moveChats(ids, folder, { choice });
  assert.equal((await chatTarget(original.id))?.effort, 'xhigh');
  await saveDefaults(folder, {});
  await moveChats(ids, null);
  await assert.rejects(moveChats(ids, folder, { project }), { status: 409 });
  assert.equal((await chatTarget(created.id))?.effort, 'xhigh');
  assert.equal((await chatTarget((await createChat({ folder })).id))?.agent.cli, 'claude');
  await saveDefaults(folder, { project });
  await deleteFolder(folder, { chats: 'delete' });
  assert.equal(await mem.getSetting(folderKey(folder)), null);
  assert.equal(await mem.getSetting(projectKey(created.id)), null);
  assert.equal(await mem.getSetting(projectKey(original.id)), project);
  await deleteChats(ids);
  assert.equal(await mem.getSetting(projectKey(moved.id)), null);
  assert.equal(await mem.getSetting(chatChoiceKey(original.id)), null);
});

test('a folder mode starts new chats with its profile and project, never a supplied grant', async (t) => {
  const { createFolder, deleteFolder } = await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const folder = (await createFolder('Orchard'))!.id;
  const child = (await createFolder('Seeds', folder))!.id;
  t.after(async () => {
    await deleteFolder(child, { chats: 'delete' });
    await deleteFolder(folder, { chats: 'delete' });
  });
  const { profiles } = await catalog();
  const profile = profiles.find((p) => p.cli === 'codex')!.id;
  const choice = { profile, mode: 'auto' };
  const project = '~/Orchard';
  mkdirSync(join(home, 'Orchard', '.git'), { recursive: true });
  await assert.rejects(saveDefaults(folder, { choice: { profile, mode: 'other' } }), {
    status: 400
  });
  if (['darwin', 'linux'].includes(process.platform)) {
    const grokChoice = { profile: profiles.find((p) => p.cli === 'grok')!.id, mode: 'auto' };
    await saveDefaults(folder, { choice: grokChoice, project, isolated: true });
    assert.equal((await folderDefaults(folder)).choice?.mode, 'auto');
  } else assert.ok(!profiles.some((p) => p.cli === 'grok'));
  await saveDefaults(folder, {
    choice: { ...choice, autoProject: '~/Unrelated' },
    project,
    isolated: true
  });
  assert.deepEqual(await folderDefaults(folder), { choice, project, isolated: true });
  assert.ok(
    (
      await mem.db.query(
        "select 1 from approval_history where category='chat-mode' and scope='folder' and decision='allowed' and profile_id=$1 and provider='codex'",
        [profile]
      )
    ).rows.length
  );
  const make = async (body: unknown) =>
    (await (await create.POST(send(body) as Parameters<typeof create.POST>[0])).json()).chat.id;
  const chat = await make({ folder });
  assert.deepEqual(await mem.getSetting(chatChoiceKey(chat)), { ...choice, autoProject: project });
  assert.equal((await chatTarget(chat))?.mode, 'auto');
  assert.equal(
    (
      await mem.db.query(
        "select id from approval_history where chat_id=$1 and category='chat-mode' and decision='allowed'",
        [chat]
      )
    ).rows.length,
    1
  );
  assert.equal((await chatTarget(await make({ folder: child })))?.mode, undefined);
  assert.equal((await chatTarget(await make({ folder, choice: { profile } })))?.mode, undefined);
  await saveDefaults(folder, { choice, project, isolated: false });
  assert.deepEqual(await mem.getSetting(chatChoiceKey(await make({ folder }))), choice);
  await saveDefaults(folder, {});
  assert.equal((await chatTarget(await make({ folder })))?.mode, undefined);
  assert.equal((await chatTarget(chat))?.mode, 'auto');
});

test('a move applies only the reviewed mode, profile, model and project', async (t) => {
  const { createFolder, deleteFolder, moveChats } =
    await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const folder = (await createFolder('Project'))!.id;
  t.after(async () => {
    await deleteFolder(folder, { chats: 'delete' });
  });
  const { primary, profiles } = await catalog();
  const profile = profiles.find((p) => p.cli === 'codex')!.id;
  const override = { model: 'example', effort: 'xhigh' };
  const choice = { profile, mode: 'auto' };
  const project = '~/Project';
  mkdirSync(join(home, 'Project', '.git'), { recursive: true });
  const chat = (await createChat({})).id;
  const ids = [chat, (await createChat({})).id];
  const pick = () => mem.getSetting(chatChoiceKey(chat));
  await save({ chat, choice: { profile, override, mode: 'plan' } });
  await saveDefaults(folder, { choice, project, isolated: true });
  await moveChats(ids, folder);
  assert.deepEqual(await pick(), { profile, override, mode: 'plan' });
  const { startSession, stopSession, sessionOf, setPreset } =
    await import('../src/lib/server/live/session.ts');
  const started = startSession(chat, join(home, 'Project'), access);
  assert.ok(started.ok);
  t.after(() => {
    stopSession(chat);
  });
  await moveChats(ids, folder, { choice });
  assert.equal(sessionOf(chat)?.preset, undefined);
  assert.ok(setPreset(chat, started.session.id, profile, 'auto'));
  assert.deepEqual(await pick(), { ...choice, override });
  assert.deepEqual(await mem.getSetting(chatChoiceKey(ids[1])), choice);
  await moveChats(ids, folder, { choice, project, isolated: true });
  assert.deepEqual(await pick(), { ...choice, override, autoProject: project });
  const other = { model: 'second', effort: 'low' };
  await saveDefaults(folder, { choice: { profile, override: other, mode: 'ask' } });
  await assert.rejects(moveChats(ids, folder, { choice }), { status: 409 });
  await moveChats(ids, folder, { choice: { profile, override: other } });
  assert.deepEqual(await pick(), { ...choice, override: other, autoProject: project });
  const revocations = async () =>
    (
      await mem.db.query<{ chat_id: string }>(
        "select chat_id from approval_history where chat_id=any($1::text[]) and category='chat-mode' and decision='revoked' and profile_id=$2",
        [ids, profile]
      )
    ).rows.map((r) => r.chat_id);
  const before = await revocations();
  await moveChats(ids, folder, { choice: { profile, mode: 'ask' } });
  assert.deepEqual(await pick(), { profile, override: other, mode: 'ask' });
  assert.equal(sessionOf(chat)?.preset, undefined);
  assert.deepEqual((await revocations()).sort(), [...before, ...ids].sort());
  await saveDefaults(folder, { choice: { profile: primary } });
  await moveChats(ids, folder, { choice: { profile: primary } });
  assert.deepEqual(await pick(), { profile: primary });
});

test('only connected profiles and supported model options reach the picker', async () => {
  const { profiles } = await catalog();
  assert.deepEqual(
    profiles
      .filter((p) => p.cli === 'claude')
      .map((p) => p.label)
      .sort(),
    ['Default', 'work']
  );
  assert.doesNotMatch(JSON.stringify(profiles), /unconnected|fixture|internal|api_key|profileDir/);
  const p = profiles.find((p) => p.cli === 'codex')!;
  assert.deepEqual(p.inherited, { model: 'example', effort: 'medium' });
  for (const override of [
    { model: 'second', effort: 'max' },
    { model: '--unsafe', effort: '' },
    { model: 'internal', effort: '' }
  ]) {
    assert.equal(validChoice(p, override), null);
    await assert.rejects(save({ chat: 'one', choice: { profile: p.id, override } }), {
      status: 400
    });
  }
  await assert.rejects(save({ defaults: true, choice: { profile: p.id, override: p.saved } }), {
    status: 409
  });
  await assert.rejects(save({ chat: 'one', choice: { profile: other } }), { status: 409 });
  const g = await modelOptions({ cli: 'grok', profileDir: grok });
  assert.deepEqual(g.models, [{ id: 'example-grok', efforts: ['high'], defaultEffort: '' }]);
  if (['darwin', 'linux'].includes(process.platform))
    assert.equal(profiles.find((p) => p.cli === 'grok')?.label, 'work');
});
test('existing profiles follow changes on disk until overridden, then reset to the current profile', async () => {
  const { primary } = await catalog();
  const read = async () => {
    const t = await chatTarget('one');
    return [t?.model, t?.effort];
  };
  assert.deepEqual(await read(), ['opus', 'high']);
  const override = { model: 'sonnet', effort: 'low' };
  await save({ defaults: true, choice: { profile: primary, override } });
  writeFileSync(
    join(claude, 'settings.json'),
    JSON.stringify({ model: 'fable', effortLevel: 'medium' })
  );
  assert.deepEqual(await read(), ['sonnet', 'low']);
  await save({ defaults: true, choice: { profile: primary, override: { model: '', effort: '' } } });
  assert.deepEqual(await read(), ['fable', 'medium']);
});
test('Home carries the override through the first send, independent chats call the selected login, and reset works', async () => {
  const { profiles, primary } = await catalog();
  const profile = profiles.find((p) => p.cli === 'codex')!.id;
  await save({
    defaults: true,
    choice: { profile: primary, override: { model: 'opus', effort: 'low' } }
  });
  const choice = { profile, override: { model: 'example', effort: 'xhigh' } };
  const { chat } = await (
    await create.POST(send({ choice }) as Parameters<typeof create.POST>[0])
  ).json();
  const otherChat = await createChat({});
  const marks = async () => {
    const { chats } = await (await create.GET()).json();
    return new Map(chats.map((c: { id: string; providerMark?: string }) => [c.id, c.providerMark]));
  };
  assert.equal(chat.providerMark, 'codex');
  const initial = await marks();
  assert.equal(initial.get(chat.id), 'codex');
  assert.equal(initial.get(otherChat.id), 'claude');
  assert.deepEqual((await catalog(chat.id)).choice, choice);
  const [left, right] = await Promise.all([
    say(chat.id, 'Describe an apple'),
    say(otherChat.id, 'Describe a pear')
  ]);
  assert.equal(left?.reply.text, 'Done.');
  assert.equal(right?.reply.text, 'Done.');
  const one = fake.runs.find((r) => r.cli === 'codex')!,
    two = fake.runs.find((r) => r.cli === 'claude')!;
  assert.equal(one.agent.profileDir, codex);
  assert.equal(one.chatInput?.model, 'example');
  assert.ok(one.args.includes('model_reasoning_effort="xhigh"'));
  assert.equal(two.agent.profileDir, claude);
  assert.equal(two.chatInput?.model, 'opus');
  assert.equal(two.chatInput?.effort, 'low');
  await save({ chat: chat.id, choice: { profile, override: { model: 'second', effort: '' } } });
  assert.equal((await chatTarget(chat.id))?.effort, 'low');
  await save({ chat: chat.id, choice: null });
  assert.equal((await chatTarget(chat.id))?.model, 'opus');
  assert.equal((await marks()).get(chat.id), 'claude');
  assert.deepEqual(await mem.getSetting('access'), access);
  await deleteChat(chat.id);
  assert.equal(await mem.getSetting(chatChoiceKey(chat.id)), null);
});
test('a failed chat reconnects only its own login and never replays the message', async (t) => {
  const { trace, withHistory } = await import('../src/lib/server/diagnostics.ts');
  const { openHistory } = await import('../src/lib/server/diagnostic-store.ts');
  const db = openHistory(join(home, 'chat-diagnostics'));
  t.after(() => db.close());
  const run = (chat: string, text: string) => withHistory(db, () => trace(() => say(chat, text)));
  const { POST: connect, _useConnectRunner } = await import('../src/routes/api/connect/+server.ts');
  const { setTimeout: delay } = await import('node:timers/promises');
  t.after(() => {
    useCliRunner(fake.runner);
    _useConnectRunner(null);
  });
  const chat = (await createChat({})).id;
  const profile = (await catalog()).profiles.find((p) => p.cli === 'codex')!.id;
  const choice = { profile };
  await save({ chat, choice });
  const rejected = fakeCli(() => ({
    code: 1,
    stdout: JSON.stringify({
      type: 'turn.failed',
      error: { message: 'Your refresh token has expired.' }
    })
  }));
  useCliRunner(rejected.runner);
  const line = await run(chat, 'Describe a plum');
  const id = (await catalog(chat)).profiles.find((p) => p.id === profile)?.signInId;
  assert.ok(id);
  assert.deepEqual(line?.reply.trail?.signIn, { cli: 'codex', id });
  assert.equal(line?.reply.trail?.diagnostic, undefined);
  const commands: string[] = [];
  _useConnectRunner(async (cmd, args, env) => {
    assert.equal(env.CODEX_HOME, undefined); // The standard login uses the CLI default.
    commands.push([cmd, ...args].join(' '));
    return { ok: true, out: args.includes('status') ? 'Logged in using ChatGPT' : '' };
  });
  const url = new URL('http://127.0.0.1:4611/api/connect');
  async function post(body: object) {
    const request = new Request(url, {
      method: 'POST',
      headers: { origin: url.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return (await connect({ url, request } as never)).json();
  }
  const action = 'reconnect';
  assert.equal((await post({ action, id })).ok, false);
  await save({ chat, choice: null });
  assert.equal((await post({ action, id, chat })).ok, false);
  assert.deepEqual(commands, []);
  await save({ chat, choice });
  let result = await post({ action, id, chat });
  assert.ok(result.pending);
  for (let i = 0; i < 80 && result.pending; i++) {
    await delay(20);
    result = await post({ action: 'progress', id: result.pending });
  }
  assert.equal(result.ok, true);
  assert.deepEqual(commands, ['codex login', 'codex login status']);
  assert.equal(rejected.runs.length, 1);
  assert.equal((await post({ action, id, chat })).ok, false);
  assert.deepEqual(await mem.getSetting('access'), access);
  useCliRunner(fakeCli(() => ({ code: 1, stdout: '' })).runner);
  const failed = await run(chat, 'Describe a cherry');
  assert.equal(failed?.reply.trail?.signIn, undefined);
  assert.ok(failed?.reply.trail?.diagnostic);
});

test(
  'Linux keeps the selected local service available without a folder and rejects dangling links and missing logins',
  { skip: process.platform !== 'linux' },
  async () => {
    const { useOllamaTransport } = await import('../src/lib/server/ai/ollama.ts');
    const exe = join(bin, 'ollama');
    const absent = join(home, '.ollama');
    const cloud = join(bin, 'agy');
    writeFileSync(exe, '', { mode: 0o700, flag: 'wx' });
    writeFileSync(cloud, '', { mode: 0o700, flag: 'wx' });
    useOllamaTransport(async () =>
      Response.json({ models: [{ name: 'fixture', capabilities: ['completion'] }] })
    );
    try {
      await mem.setSetting('access', { ...access, agent: { cli: 'ollama', profileDir: absent } });
      const local = await catalog();
      assert.ok(local.profiles.some((p) => p.id === local.primary && p.cli === 'ollama'));
      symlinkSync(join(home, 'unavailable-target'), absent);
      const linked = await catalog();
      assert.ok(!linked.profiles.some((p) => p.id === linked.primary));
      await mem.setSetting('access', { ...access, agent: { cli: 'agy' } });
      const missing = await catalog();
      assert.ok(!missing.profiles.some((p) => p.id === missing.primary));
    } finally {
      useOllamaTransport(null);
      await mem.setSetting('access', access);
      rmSync(exe);
      rmSync(cloud);
      rmSync(absent, { force: true });
    }
  }
);

test('limited chat warnings follow the global text switch and the selected login', async () => {
  const { primary, profiles } = await catalog();
  const second = profiles.find((p) => p.cli === 'claude' && p.label === 'work')!;
  assert.ok(second && second.id !== primary);
  assert.equal(second.textLimit, undefined);
  try {
    await mem.setSetting('profile-text:' + second.id, false);
    const limited = await catalog();
    assert.equal(limited.profiles.find((p) => p.id === second.id)?.textLimit, 'profile-access');
    assert.equal(limited.profiles.find((p) => p.id === primary)?.textLimit, undefined);
    await mem.setSetting('access', { ...access, aiReadsText: false });
    const all = await catalog();
    assert.ok(all.profiles.length >= 2);
    assert.ok(all.profiles.every((p) => p.textLimit === 'full-text'));
  } finally {
    await mem.setSetting('access', access);
    await mem.setSetting('profile-text:' + second.id, true);
  }
});

test('alternate logins never inherit primary permissions or silently fall back', async () => {
  const p = (await catalog()).profiles.find((p) => p.label === 'work' && p.cli === 'claude')!;
  const chat = await createChat({});
  await save({ chat: chat.id, choice: { profile: p.id } });
  const target = await chatTarget(chat.id);
  await withChatTarget(target, async () => {
    assert.equal(await fullTextAllowed(chatAccess(access)), true);
  });
  await mem.setSetting('profile-text:' + p.id, false);
  const roster = await catalog();
  assert.equal(roster.profiles.find((profile) => profile.id === p.id)?.limited, true);
  assert.equal(
    roster.profiles.find((profile) => profile.id === roster.primary)?.limited,
    undefined
  );
  const menu = await catalog(chat.id);
  assert.equal(menu.profiles.find((profile) => profile.id === p.id)?.limited, true);
  assert.equal(menu.profiles.find((profile) => profile.id === menu.primary)?.limited, undefined);
  await withChatTarget(target, async () => {
    assert.equal(chatAccess(access)?.agent?.profileDir, other);
    assert.equal(chatAccess(access)?.agentTools, false);
    assert.equal(await fullTextAllowed(access), false);
    assert.equal(await fullTextAllowed(chatAccess(access)), false);
    assert.equal(chatAccess({ ...access, privateMode: true }), null);
    assert.equal(chatAccess({ ...access, agent: { cli: 'codex' } }), null);
  });
  assert.equal(await fullTextAllowed(access), true);
  await mem.setSetting('dev-ai:claude:' + other, false);
  await assert.rejects(chatTarget(chat.id), { status: 409 });
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.deepEqual((await catalog()).profiles, []);
  await assert.rejects(save({ chat: chat.id, choice: { profile: p.id } }), { status: 409 });
});

test('Persistent requires an individual chat even with saved, folder and profile defaults', async (t) => {
  const { defaultEfforts } = await import('../src/lib/chats/models.ts');
  const { defaultsKey, idOf } = await import('../src/lib/server/chat-models.ts');
  const { createFolder, deleteFolder, moveChats } =
    await import('../src/lib/server/chat-folders.ts');
  const { folderKey, folderDefaults, saveDefaults } =
    await import('../src/lib/server/folder-defaults.ts');
  const file = join(codex, 'config.toml');
  const original = readFileSync(file, 'utf8');
  const folder = (await createFolder('Science'))!.id;
  const profile = idOf({ cli: 'codex', profileDir: codex });
  const override = { model: 'example', effort: 'persistent' };
  const choice = { profile, override };
  const before = await mem.getSetting('access');
  useCliRunner(fake.runner);
  t.after(async () => {
    writeFileSync(file, original);
    await mem.setSetting('access', before);
    await mem.setSetting(defaultsKey(profile), null);
    await deleteFolder(folder, { chats: 'delete' });
  });
  await mem.setSetting('access', { ...access, agent: { cli: 'codex', profileDir: codex } });
  writeFileSync(file, original.replace('medium', 'persistent'));
  await assert.rejects(save({ defaults: true, choice }), { status: 400 });
  await assert.rejects(saveDefaults(folder, { choice }), { status: 400 });
  await mem.setSetting(defaultsKey(profile), override);
  await mem.setSetting(folderKey(folder), { choice });
  const p = (await catalog()).profiles.find((p) => p.id === profile)!;
  assert.deepEqual(p.saved, { model: 'example', effort: '' });
  assert.equal(p.inherited.effort, 'medium');
  assert.deepEqual(defaultEfforts(p.models[0]), ['medium', 'xhigh']);
  assert.equal((await chatTarget('fresh'))?.effort, 'medium');
  assert.equal((await folderDefaults(folder)).choice?.override?.effort, '');
  const chat = await createChat({ folder });
  assert.equal((await chatTarget(chat.id))?.effort, 'medium');
  await assert.rejects(moveChats([chat.id], folder, { choice }), { status: 400 });
  await save({ chat: chat.id, choice });
  assert.equal((await chatTarget(chat.id))?.effort, 'persistent');
  await say(chat.id, 'Describe a peach');
  assert.ok(fake.runs.at(-1)?.args.includes('model_reasoning_effort="persistent"'));
  await save({ chat: chat.id, choice: null });
  assert.equal((await chatTarget(chat.id))?.effort, 'medium');
  await say(chat.id, 'Describe a pear');
  assert.ok(fake.runs.at(-1)?.args.includes('model_reasoning_effort="medium"'));
});

test('a folder can opt out of connectors independently of isolation and AI settings', async () => {
  const { createFolder, moveChats, deleteFolder } =
    await import('../src/lib/server/chat-folders.ts');
  const { saveDefaults, connectorKey } = await import('../src/lib/server/folder-defaults.ts');
  const folder = (await createFolder('Offline project'))!.id;
  await saveDefaults(folder, { connectors: false });
  const chat = await createChat({ folder });
  assert.equal(await mem.getSetting(connectorKey(chat.id)), false);
  const other = await createChat({});
  await moveChats([other.id], folder, { connectors: false });
  assert.equal(await mem.getSetting(connectorKey(other.id)), false);
  await assert.rejects(saveDefaults(folder, { connectors: 'false' }), { status: 400 });
  await deleteFolder(folder, { chats: 'delete' });
  assert.equal(await mem.getSetting(connectorKey(chat.id)), null);
});

test('a desktop without a command sandbox only offers Plan and Ask me', async () => {
  const { chatModes, modes } = await import('#lib/chats/models.ts');
  assert.deepEqual(
    chatModes(false).map((m) => m.value),
    ['plan', 'ask']
  );
  assert.deepEqual(chatModes(true), modes);
  const saved = chatModes(false, 'auto');
  assert.deepEqual(
    saved.map((m) => m.value),
    ['plan', 'ask', 'auto']
  );
  assert.deepEqual(saved.at(-1), { value: 'auto', label: '🚀 Auto (saved)', disabled: true });
  assert.deepEqual(chatModes(true, 'auto'), modes);
});

test('modes stay with a supported profile and never become global defaults', async (t) => {
  const before = await mem.getSetting('access');
  t.after(async () => {
    await mem.setSetting('access', before);
  });
  await mem.setSetting('access', access);
  const { checkDefaults } = await import('../src/lib/server/folder-defaults.ts');
  const { modeScope } = await import('../src/lib/server/live/mode.ts');
  const { id: chat } = await createChat({});
  const { profiles } = await catalog(chat);
  for (const cli of ['darwin', 'linux'].includes(process.platform)
    ? ['claude', 'codex', 'grok']
    : ['claude', 'codex']) {
    const profile = profiles.find((p) => p.cli === cli)!.id;
    const choice = { profile, mode: 'auto' };
    await assert.rejects(save({ chat, choice }), { status: 409 });
    await assert.rejects(
      save({ chat, choice, reviewed: { session: 'expired', downloads: false } }),
      { status: 409 }
    );
    assert.deepEqual(await checkDefaults({ choice }), { choice });
    await assert.rejects(save({ defaults: true, choice }));
    await assert.rejects(save({ chat, choice: { profile, mode: 'bypass' } }), { status: 400 });
    for (const mode of ['plan', 'ask', 'edits', 'approve', 'auto']) {
      await save({ chat, choice: { profile, mode }, reviewed: await modeScope(chat) });
      assert.equal((await chatTarget(chat))?.mode, mode);
    }
    await save({ chat, choice: null });
    assert.equal((await chatTarget(chat))?.mode, undefined);
  }
  const { supportsAuto } = await import('../src/lib/chats/models.ts');
  assert.equal(supportsAuto('ollama'), false);
});

test('busy profile changes queue separate turns in order even with Send now', async (t) => {
  const accessBefore = await mem.getSetting('access');
  await mem.setSetting('access', access);
  const { primary, profiles } = await catalog();
  const chat = (await createChat({})).id;
  const profile = profiles.find((p) => p.cli === 'codex')!.id;
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  const runner = fakeCli(async (run) => {
    if (run.driver) {
      calls.push(run.cli);
      started.resolve();
      await finish.promise;
    }
    return { text: 'Done.' };
  });
  useCliRunner(runner.runner);
  t.after(async () => {
    finish.resolve();
    useCliRunner(fake.runner);
    await mem.setSetting('access', accessBefore);
  });
  const initial = say(chat, 'First.');
  await started.promise;
  await save({ chat, choice: { profile }, switchProfile: profile });
  const accepted = Promise.withResolvers<void>();
  const second = say(chat, 'Second.', { now: true, onAccepted: () => accepted.resolve() });
  await accepted.promise;
  await save({ chat, choice: null, switchProfile: primary });
  const third = say(chat, 'Third.');
  finish.resolve();
  await Promise.all([initial, second, third]);
  assert.deepEqual(calls, ['claude', 'codex', 'claude']);
});

test('Grok shows the default model and ordered reasoning levels without a config override', async () => {
  const { modelOptions } = await import('../src/lib/server/chat-models.ts');
  const { providers } = await import('../src/lib/chats/providers.ts');
  const profileDir = profile('grok-defaults', {
    'config.toml': '',
    'models_cache.json': {
      models: {
        default: {
          info: {
            id: 'grok-4.7-build-fast',
            hidden: false,
            supports_reasoning_effort: true,
            reasoning_efforts: ['xhigh', 'high', 'medium', 'low'].map((value) => ({
              value,
              default: value === 'high'
            }))
          }
        }
      }
    }
  });
  const { inherited, models } = await modelOptions({ cli: 'grok', profileDir });
  assert.deepEqual(inherited, { model: 'grok-4.7-build-fast', effort: 'high' });
  assert.deepEqual(models[0].efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(providers.grok.contextWindow(inherited.model), 256000);
  assert.equal(providers.grok.contextWindow('unknown'), 128000);
});

test('a paired phone opens folder and loose chats, chooses a named agent and changes only that chat’s model', async (t) => {
  const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
  const { startPhoneChat } = await import('#lib/server/remote/companion.ts');
  const { getChat } = await import('#lib/server/chats.ts');
  const { createFolder } = await import('#lib/server/chat-folders.ts');
  const { markPrivate } = await import('#lib/server/chat-privacy.ts');
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const peer = {
    deviceId: crypto.randomUUID(),
    label: 'Phone',
    identityPubKey: 'test',
    dhPubKey: 'test'
  };
  const send = (a: import('@uuli/remote-protocol').Action) => bridge.action(a, [], () => {}, peer);
  await mem.setSetting('access', access);
  const folder = (await createFolder('Mobile artwork'))!;
  const { options } = await send({ type: 'options.read' });
  assert.ok(options);
  assert.ok(options.folders.some((f) => f.id === folder.id));
  assert.ok(!JSON.stringify(options).includes(home));
  assert.ok(!JSON.stringify(options).includes('fixture'));
  const agent = options.agents.find((a) => a.id === 'builtin-pm')!;
  assert.ok(agent);
  const id = await startPhoneChat({ agent: agent.id, folder: folder.id }, () => true);
  const opened = await getChat(id);
  assert.equal(opened?.chat.context, 'agent:' + agent.id);
  assert.equal(agent.icon, 'portrait:pm');
  assert.ok(!(await send({ type: 'chats.list' })).chats?.some((c) => c.chatId === id));
  assert.equal((await send({ type: 'chats.read', chatId: id })).agent, agent.id);
  assert.equal(opened?.chat.folder_id, folder.id);
  const loose = await startPhoneChat({}, () => true);
  assert.equal((await getChat(loose))!.chat.folder_id, null);
  const codex = options.profiles.find((p) => p.provider === 'Codex')!;
  const choice = { profile: codex.id, model: 'example', effort: 'medium' };
  await send({ type: 'models.set', chatId: id, choice });
  assert.equal(
    (await send({ type: 'chats.list' })).chats?.find((c) => c.chatId === id)?.agent,
    agent.id
  );
  assert.deepEqual((await send({ type: 'options.read', chatId: id })).options?.choice, choice);
  assert.equal(await mem.getSetting(chatChoiceKey(loose)), null);
  await assert.rejects(
    send({ type: 'models.set', chatId: id, choice: { ...choice, model: 'unknown' } })
  );
  await assert.rejects(
    send({ type: 'models.set', chatId: id, choice: { ...choice, mode: 'auto' } as typeof choice })
  );
  await assert.rejects(startPhoneChat({ agent: 'not-available' }, () => true));
  await assert.rejects(startPhoneChat({ folder: crypto.randomUUID() }, () => true));
  await markPrivate(id, true);
  await assert.rejects(send({ type: 'models.set', chatId: id, choice: null }));
  await assert.rejects(send({ type: 'options.read', chatId: id }));
  const { PNG } = await import('pngjs');
  const { normalizeAvatar } = await import('#lib/server/workflows/identity.ts');
  const png = new PNG({ width: 256, height: 256 });
  png.data.fill(200);
  const avatar = normalizeAvatar(PNG.sync.write(png).toString('base64'))!;
  await mem.db.query(
    "insert into agents(id,name,slug,role,scope,icon,summary,instructions,target) values('mobile-fern','Fern','mobile-fern','custom','global',$1,'Researcher','Read the notes',$2)",
    [avatar.icon, JSON.stringify({ profileId: codex.id, cli: 'codex', mode: 'plan' })]
  );
  await mem.setSetting('agent-' + avatar.icon, avatar.png);
  const request = { type: 'agents.portrait' as const, id: 'mobile-fern', icon: avatar.icon };
  const image = (await send(request)).portrait!;
  assert.equal(PNG.sync.read(Buffer.from(image, 'base64')).width, 128);
  await assert.rejects(send({ ...request, id: agent.id }));
  await assert.rejects(send({ ...request, icon: 'avatar:' + 'a'.repeat(64) }));
  await mem.db.query("update agents set deleted_at=now() where id='mobile-fern'");
  await assert.rejects(send(request));
});

test('phone mode reviews follow the active provider and project and preserve the mode when creating a project', async (t) => {
  const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
  const { projectKey, treeKey } = await import('#lib/server/folder-defaults.ts');
  const { markPrivate } = await import('#lib/server/chat-privacy.ts');
  const { available } = await import('@uuli/platform');
  const { existsSync } = await import('node:fs');
  await mem.setSetting('access', access);
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const peer = {
    deviceId: crypto.randomUUID(),
    label: 'Phone',
    identityPubKey: 'test',
    dhPubKey: 'test'
  };
  const send = (a: import('@uuli/remote-protocol').Action) => bridge.action(a, [], () => {}, peer);
  const options = (await send({ type: 'options.read' })).options!;
  const choice = {
    profile: options.profiles.find((p) => p.provider === 'Codex')!.id,
    model: 'example',
    effort: 'medium'
  };
  const chatId = (await send({ type: 'chats.create', setup: { agent: 'builtin-pm', choice } }))
    .chatId!;
  const get = async () => (await send({ type: 'workspace.read', chatId })).workspace!;
  const change = (revision: string, change: import('@uuli/remote-protocol').WorkspaceChange) =>
    send({ type: 'workspace.change', chatId, revision, change });
  let view = await get();
  assert.deepEqual(
    view.modes,
    available('live-commands') ? ['plan', 'ask', 'edits', 'approve', 'auto'] : ['plan', 'ask']
  );
  for (const mode of view.modes) {
    view = (await change(view.revision, { action: 'mode', mode })).workspace!;
    assert.equal(view.mode, mode);
    assert.deepEqual((await send({ type: 'options.read', chatId })).options?.choice, choice);
    assert.equal((await mem.getSetting<{ mode: string }>(chatChoiceKey(chatId)))?.mode, mode);
  }
  const create = { action: 'create' as const, name: 'Stage notes' };
  if (!available('live-commands'))
    assert.ok((await change(view.revision, { action: 'mode', mode: 'auto' })).issue);
  const selected = view.mode;
  const previous = view.revision;
  view = (await change(view.revision, { action: 'mode', mode: 'plan' })).workspace!;
  assert.ok((await change(previous, create)).issue);
  await mem.setSetting(treeKey(chatId), { path: 'tree' });
  assert.match((await change(view.revision, create)).issue!, /worktree/);
  assert.ok(!existsSync(join(home, 'Uuli', 'Projects', 'stage-notes')));
  await mem.setSetting(treeKey(chatId), null);
  view = (await change((await get()).revision, { action: 'mode', mode: selected })).workspace!;
  const before = view.revision;
  view = (await change(before, create)).workspace!;
  assert.equal(view.mode, selected);
  assert.equal(view.project?.name, create.name);
  assert.equal(await mem.getSetting(projectKey(chatId)), '~/Uuli/Projects/stage-notes');
  assert.equal(
    (await send({ type: 'options.read', chatId })).options?.settings?.project?.id,
    view.project?.id
  );
  assert.ok(!JSON.stringify(view).includes('~/Uuli'));
  assert.ok(!JSON.stringify(view).includes(home));
  assert.ok((await change(before, { action: 'mode', mode: 'auto' })).issue);
  assert.match((await change(view.revision, create)).issue!, /exists/);
  const id = view.project!.id;
  const second = (await send({ type: 'chats.create', setup: {} })).chatId!;
  const list = (await send({ type: 'workspace.read', chatId: second, search: 'STAGE' })).workspace!;
  assert.ok(list.projects.some((p) => p.id === id));
  const link = { action: 'link' as const, id };
  assert.ok(
    (
      await send({
        type: 'workspace.change',
        chatId: second,
        revision: view.revision,
        change: link
      })
    ).issue
  );
  assert.equal(
    (
      await send({
        type: 'workspace.change',
        chatId: second,
        revision: list.revision,
        change: link
      })
    ).workspace?.project?.id,
    id
  );
  await assert.rejects(change(view.revision, { ...link, id: '/tmp' }));
  await assert.rejects(change(view.revision, { ...create, path: '/tmp' } as typeof create));
  await markPrivate(chatId, true);
  await assert.rejects(get());
  await assert.rejects(change(view.revision, link));
});

test('forks keep the active profile, model, reasoning and mode without project approval', async () => {
  const { forkChoice, modes } = await import('#lib/chats/models.ts');
  const profile = (await catalog()).profiles.find((p) => p.cli === 'codex')!;
  const override = { model: 'example', effort: 'xhigh' };
  for (const { value: mode } of modes) {
    const choice = { profile: profile.id, override, mode };
    assert.deepEqual(forkChoice(profile, { ...choice, autoProject: 'Science' }), choice);
  }
  assert.equal(forkChoice(profile, null).mode, 'ask');
  assert.equal(forkChoice({ ...profile, cli: 'acp', chatOnly: true }).mode, undefined);
});
