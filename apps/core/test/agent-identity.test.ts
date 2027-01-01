import { PassThrough } from 'node:stream';
import type { DriverHost } from '../src/lib/server/ai/chat-driver.ts';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PNG } from 'pngjs';
import { fakeCli, codexStream } from './fake-cli.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('agent-identity', { scan: true, tmp: true });
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
const profileDir = join(home, '.codex');
mkdirSync(bin);
mkdirSync(profileDir, { mode: 0o700 });
writeFileSync(join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex'), '', { mode: 0o700 });
writeFileSync(join(profileDir, 'config.toml'), 'model = "example"');
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';

const { identityRequest, identityPrompt, normalizeAvatar } =
  await import('../src/lib/server/workflows/identity.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { idOf } = await import('../src/lib/server/chat-models.ts');
const { memory } = await import('@uuli/memory');
const { GET, POST } = await import('../src/routes/api/agents/identity/+server.ts');
const { POST: saveAgent } = await import('../src/routes/api/agents/+server.ts');
const agent = { cli: 'codex' as const, profileDir };
const profile = idOf(agent);
const access = { agent, sources: {}, folders: [], aiReadsText: true };
const mem = await memory();
await mem.setSetting('access', access);
const png = PNG.sync.write(new PNG({ width: 256, height: 256, fill: true }));
const request = (body: unknown) => ({
  request: new Request('http://localhost/api/agents/identity', {
    method: 'POST',
    body: JSON.stringify(body)
  })
});
const generate = (body: unknown) => POST(request(body) as Parameters<typeof POST>[0]);
const save = (body: unknown) => saveAgent(request(body) as Parameters<typeof saveAgent>[0]);
const read = (icon: string) =>
  GET({
    url: new URL('http://localhost/api/agents/identity?avatar=' + icon.slice(7))
  } as Parameters<typeof GET>[0]);
const portrait = { action: 'portrait', profile, style: 'uuli', description: 'A starry owl' };
const fake = fakeCli(async (run) => {
  if (!run.driver) return { text: 'Iris' };
  if (run.input.includes('event portrait')) {
    const stdout = new PassThrough();
    const start = (() => ({ stdin: new PassThrough(), stdout })) as unknown as DriverHost['start'];
    const ids = { threadId: 'thread', turnId: 'turn' };
    const result = png.toString('base64');
    const item = { type: 'imageGeneration', id: 'avatar', status: 'completed', result };
    const turn = { id: 'turn', status: 'completed' };
    const frames = [
      { id: 0, result: {} },
      {
        id: 1,
        result: {
          config: {
            features: { tool_call_mcp_elicitation: true },
            apps: { _default: { default_tools_approval_mode: 'prompt' } }
          }
        }
      },
      {
        id: 2,
        result: {
          thread: { id: 'thread', ephemeral: true },
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandbox: { type: 'readOnly', networkAccess: false }
        }
      },
      { id: 3, result: { turn } },
      { method: 'turn/started', params: { ...ids, turn } },
      { method: 'item/completed', params: { ...ids, item } },
      {
        method: 'item/completed',
        params: { ...ids, item: { type: 'agentMessage', text: 'Done' } }
      },
      { method: 'turn/completed', params: { ...ids, turn } }
    ];
    stdout.end(frames.map((f) => JSON.stringify(f)).join('\n') + '\n');
    assert.equal(
      await run.driver({
        start,
        emit: () => {},
        env: {},
        signal: new AbortController().signal,
        executable: process.execPath
      }),
      true
    );
    return { stream: [{ type: 'turn.completed' }] };
  }
  if (run.input.includes('starry owl')) {
    if (run.images?.length) assert.ok(existsSync(run.images[0]));
    const path = join(run.cwd, '.codex', 'generated_images', 'fixture');
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'portrait.png'), png);
    return { stream: [{ type: 'turn.completed' }] };
  }
  return { stream: codexStream({ text: 'Done' }) };
});
useCliRunner(fake.runner);
after(() => useCliRunner(null));

test('avatar style stays opt-in and private agent instructions are rejected', () => {
  const style = (style: string) =>
    identityPrompt(identityRequest.parse({ ...portrait, style })).system.join(' ');
  assert.match(style('uuli'), /clay/);
  assert.doesNotMatch(style('custom'), /clay|pastel/);
  for (const extra of [
    { instructions: 'private instructions' },
    { url: 'https://example.org' },
    { style: 'other' },
    { description: '' }
  ]) {
    assert.equal(identityRequest.safeParse({ ...portrait, ...extra }).success, false);
  }
  assert.equal(normalizeAvatar(Buffer.from('not an image').toString('base64')), undefined);
  assert.equal(
    normalizeAvatar(
      PNG.sync.write(new PNG({ width: 32, height: 32, fill: true })).toString('base64')
    ),
    undefined
  );
});

test('generation uses only disposable output and logs each explicit request with tools off', async () => {
  const result = await generate(portrait);
  assert.equal(result.headers.get('content-type'), 'image/png');
  assert.equal(PNG.sync.read(Buffer.from(await result.arrayBuffer())).width, 256);
  assert.equal(fake.runs.length, 1);
  assert.equal(fake.runs[0].ownSetup, false);
  assert.equal(existsSync(fake.runs[0].cwd), false);
  assert.match(fake.runs[0].input, /starry owl/);
  assert.match(fake.runs[0].input, /clay/);
  const [row] = await mem.egress({ limit: 1 });
  assert.equal(row.purpose, 'chat');
  assert.equal(row.tools, false);
  assert.equal(row.ok, true);
  await assert.rejects(generate({ ...portrait, description: 'missing output' }), { status: 502 });
  const name = await generate({ action: 'name', profile, role: 'Designer' });
  assert.deepEqual(await name.json(), { name: 'Iris' });
  assert.match(fake.runs.at(-1)!.input, /Designer/);
  assert.doesNotMatch(fake.runs.at(-1)!.input, /starry owl/);
  const count = fake.runs.length;
  await assert.rejects(generate({ ...portrait, profile: 'missing' }), { status: 409 });
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(generate(portrait), { status: 403 });
  await mem.setSetting('access', access);
  assert.equal(fake.runs.length, count);
});

test('saving stores only the PNG reference, preserves built-in role, and collects unreferenced images', async () => {
  const body = {
    name: 'Rin',
    slug: 'pm',
    summary: 'Designer',
    instructions: 'Check the design.',
    profileId: profile,
    model: '',
    effort: '',
    mode: 'ask'
  };
  const agentId = 'builtin-pm';
  const original = { ...body, agentId };
  await assert.rejects(save({ ...original, icon: 'https://example.org' }), { status: 400 });
  await assert.rejects(save({ ...original, portrait: 'invalid' }), { status: 400 });
  await save({ ...original, portrait: png.toString('base64') });
  const {
    rows: [record]
  } = await mem.db.query<{ icon: string; role: string; summary: string }>(
    'select icon,role,summary from agents where id=$1',
    [agentId]
  );
  assert.equal(record.role, 'pm');
  assert.equal(record.summary, 'Designer');
  assert.match(record.icon, /^avatar:[0-9a-f]{64}$/);
  const copied = { ...body, slug: 'rin-copy', name: 'Rin copy', icon: record.icon };
  const copy = await (await save(copied)).json();
  await save({ ...original, icon: 'initials' });
  assert.equal((await read(record.icon)).status, 200);
  await save({ ...copied, agentId: copy.id, icon: 'initials' });
  await assert.rejects(read(record.icon), { status: 404 });
});

test('personality is optional, validated, editable and independent of responsibilities', async () => {
  const { roster } = await import('../src/lib/server/workflows/store.ts');
  const { agentBrief } = await import('../src/lib/server/workflows/agent-chat.ts');
  const { personalityLimit } = await import('../src/lib/chats/agent-personality.ts');
  const body = {
    name: 'Leo',
    agentId: 'builtin-architect',
    slug: 'architect',
    summary: 'Architect',
    instructions: 'Check how the pieces fit.',
    profileId: profile,
    model: '',
    effort: '',
    mode: 'plan'
  };
  const current = async () =>
    (await roster(mem.db, undefined, [{ cli: 'codex', mode: 'plan' }])).find(
      (a) => a.id === body.agentId
    )!;
  assert.match((await current()).personality!, /tradeoffs/);
  for (const personality of [null, 4, {}, 'P1-ABCD', 'a\0b', 'a'.repeat(personalityLimit + 1)]) {
    await assert.rejects(save({ ...body, personality }), { status: 400 });
  }
  const connections = { defaultAccess: 'read_only', byKind: { mail: 'none' } };
  await assert.rejects(save({ ...body, connections: { defaultAccess: 'write' } }), { status: 400 });
  await save({ ...body, connections });
  const style = 'Prefer short examples.';
  await save({ ...body, personality: '  ' + style + '  ' });
  assert.equal((await current()).personality, style);
  await save(body);
  const agent = await current();
  assert.equal(agent.personality, style);
  assert.deepEqual(agent.connections, connections);
  assert.equal(agent.instructions, body.instructions);
  await mem.db.exec(
    "insert into chats(id,title,context) values('leo-chat','Testing','agent:builtin-architect')"
  );
  const brief = () => agentBrief('leo-chat', 'agent:builtin-architect', 'codex');
  assert.ok((await brief())?.includes(style));
  await save({ ...body, personality: '' });
  assert.equal((await current()).personality, '');
  assert.ok(!(await brief())?.includes(style));
  assert.ok((await brief())?.includes(body.instructions));
});

test('the primary AI drafts an account for review without creating or testing it', async () => {
  const { assist } = await import('#lib/server/connections/assist.ts');
  const { accounts } = await import('#lib/server/connections/store.ts');
  const proposed = {
    kind: 'linear',
    label: 'Linear · Orchard',
    description: 'Fruit orders',
    config: {
      url: 'https://orchard.example/mcp',
      auth: 'oauth',
      docsUrl: 'https://orchard.example/docs'
    }
  };
  const fixture = fakeCli(() => ({ text: JSON.stringify(proposed) }));
  useCliRunner(fixture.runner);
  try {
    assert.deepEqual(
      await assist('Connect my second Linear workspace', new AbortController().signal),
      proposed
    );
    assert.equal(fixture.runs.length, 1);
    assert.equal(fixture.runs[0].ownSetup, false);
    assert.equal((await accounts()).length, 0);
    assert.equal((await mem.egress({ limit: 1 }))[0].tools, false);
  } finally {
    useCliRunner(fake.runner);
  }
});

test('project icons keep the chosen style and send no folder details to the generator', async () => {
  const input = { ...portrait, project: true };
  const { system, prompt } = identityPrompt(identityRequest.parse(input));
  assert.match(system.join(' '), /square project icon/);
  assert.match(system.join(' '), /clay object/);
  assert.deepEqual(prompt, [{ theirs: portrait.description }]);
  const own = identityPrompt(identityRequest.parse({ ...input, style: 'custom' }));
  assert.doesNotMatch(own.system.join(' '), /clay|pastel|circular/);
  assert.equal(identityRequest.safeParse({ ...input, path: '~/secret' }).success, false);
  const result = await generate(input);
  assert.equal(result.headers.get('content-type'), 'image/png');
  assert.match(fake.runs.at(-1)!.input, /square project icon/);
  assert.equal(fake.runs.at(-1)!.ownSetup, false);
  assert.equal((await mem.egress({ limit: 1 }))[0].tools, false);
});

test('project photos save with their project and stay separate from agent portraits', async () => {
  const { saveProjectIcon, collectProjectIcon } =
    await import('../src/lib/server/workflows/identity.ts');
  const { previewPrefix, validProjectIcon } = await import('../src/lib/chats/project-icon.ts');
  const store = (value: unknown) => mem.db.transaction((tx) => saveProjectIcon(tx, value));
  const image = (icon: string) =>
    GET({
      url: new URL('http://localhost/api/agents/identity?projectAvatar=' + icon.slice(7))
    } as Parameters<typeof GET>[0]);
  for (const invalid of [
    'https://example.org',
    'data:image/svg+xml;base64,abc',
    previewPrefix + 'bad',
    'box'
  ])
    await assert.rejects(store(invalid), { status: 400 });
  assert.equal(await store(''), '');
  const icon = await store(previewPrefix + png.toString('base64'));
  assert.equal(validProjectIcon(icon), true);
  assert.equal(await store(icon), icon);
  await assert.rejects(read(icon), { status: 404 });
  const key = 'project-library:sample';
  await mem.setSetting(key, { icon });
  await mem.db.transaction((tx) => collectProjectIcon(tx, icon));
  assert.equal(PNG.sync.read(Buffer.from(await (await image(icon)).arrayBuffer())).width, 256);
  await mem.db.query('delete from settings where key=$1', [key]);
  await mem.db.transaction((tx) => collectProjectIcon(tx, icon));
  await assert.rejects(image(icon), { status: 404 });
  await assert.rejects(store(icon), { status: 409 });
});

test('repository icons select safe bundled marks or one emoji and fall back to a stable default', async () => {
  const { projectMark, validRepoIcon } = await import('../src/lib/chats/project-icon.ts');
  for (const icon of ['trees', 'gamepad', 'camera', 'layers', 'box', 'key', '🎄', '👩🏽‍💻'])
    assert.equal(validRepoIcon(icon), true);
  for (const icon of [
    '🎄🦊',
    'avatar:' + '1'.repeat(64),
    '../../logo.png',
    'https://example.org',
    '<svg>',
    ''
  ])
    assert.equal(validRepoIcon(icon), false);
  assert.equal(projectMark('Forest', 'camera').symbol, 'camera');
  assert.equal(projectMark('Game', '🎄').emoji, '🎄');
  assert.deepEqual(projectMark('  GAME '), projectMark('game'));
  assert.deepEqual(projectMark('Game', 'https://example.org'), projectMark('Game'));
});

test('portrait accepts a current-turn Codex image without a temporary file', async () => {
  const response = await generate({ ...portrait, description: 'event portrait' });
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(PNG.sync.read(bytes).width, 256);
});

test('both portrait styles send only the current name and role as fenced character cues', async () => {
  const agent = { name: 'Luis', role: 'Robotics engineer' };
  for (const style of ['uuli', 'custom']) {
    const input = { ...portrait, ...agent, style };
    const { system, prompt } = identityPrompt(identityRequest.parse(input));
    assert.deepEqual(prompt, [
      { theirs: 'Agent name: Luis' },
      { theirs: 'Role: Robotics engineer' },
      { theirs: portrait.description }
    ]);
    assert.doesNotMatch(system.join(' '), /Luis|Robotics engineer/);
    assert.equal(identityRequest.safeParse({ ...input, project: true }).success, false);
    await generate(input);
    assert.match(fake.runs.at(-1)!.input, /Agent name: Luis/);
    assert.match(fake.runs.at(-1)!.input, /Role: Robotics engineer/);
  }
});

test('only agent generation receives a disposable reference picture', async () => {
  const reference = png.toString('base64');
  await assert.rejects(generate({ ...portrait, reference: 'invalid' }), { status: 400 });
  await assert.rejects(generate({ ...portrait, project: true, reference }), { status: 400 });
  await generate({ ...portrait, reference });
  const run = fake.runs.at(-1)!;
  assert.doesNotMatch(run.input, /iVBOR/);
  assert.match(run.input, /visual reference/);
  assert.equal(run.images?.length, 1);
  assert.equal(existsSync(run.images![0]), false);
});
