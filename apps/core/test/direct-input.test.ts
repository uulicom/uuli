import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('direct-input', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { overlayAsk } = await import('../src/lib/server/overlay.ts');
const { sensitiveInput } = await import('../src/lib/server/direct-input.ts');

const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');

test('no panel provider call for sensitive drafts, selections or instructions in either AI mode', async () => {
  const mem = await memory();
  for (const aiReadsText of [true, false]) {
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      aiReadsText,
      agent: { cli: 'claude' }
    });
    for (const question of [
      'My door code is 1234',
      'Sign-in code 582304',
      'API key:\nfictional-test-value',
      'a '.repeat(2500) + 'AKIA' + 'IOSFODNN7EXAMPLE'
    ]) {
      for (const [result, field] of [
        [await overlayAsk('ask', {}, question), 'your instruction'],
        [await overlayAsk('explain', { selection: question }), 'the selected text'],
        [await overlayAsk('draft', { selection: 'Reply', field: question }), 'the existing draft']
      ] as const) {
        assert.ok('error' in result);
        assert.ok(result.error.includes(field));
        assert.match(result.error, /Nothing was sent/);
        assert.ok(!result.error.includes(question));
      }
    }
  }
  assert.equal((await mem.egress({ limit: 10 })).length, 0);
  assert.equal(sensitiveInput('How can I reset a password?'), false);
});

test('chat drafts and messages go through without review in either AI mode', async (t) => {
  const { ownAxes } = await import('./fake-embed.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const { useCliRunner } = await import('#lib/server/ai/run.ts');
  const models = await import('@uuli/models');
  const { createChat, getChat } = await import('#lib/server/chats.ts');
  const drafts = await import('../src/routes/api/unfinished/+server.ts');
  const fake = fakeCli(() => ({ text: 'Ready.' }));
  useCliRunner(fake.runner);
  models.useEmbedder(ownAxes());
  models.useReactor(async () => null);
  t.after(() => {
    useCliRunner(null);
    models.useEmbedder(null);
    models.useReactor(null);
  });
  const mem = await memory();
  const post = (path: string, data: object) =>
    new Request('http://localhost/api/' + path, { method: 'POST', body: JSON.stringify(data) });
  for (const aiReadsText of [false, true]) {
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      aiReadsText,
      agent: { cli: 'claude' }
    });
    const { id } = await createChat({ title: 'Garden club' });
    const save = (body: string) =>
      drafts.POST({ request: post('unfinished', { slot: 'chat:' + id, body }) } as never);
    const send = (text: string) =>
      POST({ request: post('chats/' + id, { text }), params: { id } } as never);
    const first = 'Host: I think so too.\nGuest: Okay, bye. Talk to you later.';
    const next =
      'Host: We wrote code for the 2026 campaign.\nGuest: What are the key ideas behind the campaign?';
    const page =
      'Find photos at https://www.example.com/garden-school-river-park-club/class-1984/ for the reunion.';
    const handoff =
      'Read ~/Downloads/Uuli-Token-Efficiency-Handoff.md and complete Milestone 1. Verify your worktree and dependencies first.';
    for (const text of [
      first,
      next,
      page,
      handoff,
      'API key:\nfictional-test-value',
      'Your verification code is 2026',
      'The door code is 7777',
      'Build aB79pLm0F8VhJc5rD42KxZ3q'
    ]) {
      assert.equal((await save(text)).status, 200);
      const before = fake.runs.length;
      assert.equal((await send(text)).status, 200);
      assert.ok(fake.runs.slice(before).some((r) => r.input?.includes(text)));
      assert.ok(
        (await getChat(id))!.messages.some((line) => line.role === 'you' && line.text === text)
      );
    }
  }
});

test('a location refers to the original text even when whitespace spans lines', async () => {
  const { inputIssue } = await import('#lib/server/direct-input.ts');
  const { inputOffset, editorHint } = await import('#lib/input-warning.ts');
  const padded = '\n  🌱 example';
  const shifted = editorHint(padded, { rule: 'assignment', line: 1, column: 3 });
  assert.equal(inputOffset(padded, shifted), padded.indexOf('example'));
  const draft = 'Intro\n🌱 API key: invented-value';
  const hint = inputIssue('draft', draft);
  assert.ok(hint);
  assert.equal(inputOffset(draft, hint), draft.indexOf('API key'));
  assert.deepEqual(inputIssue('draft', 'Intro    line\r\n   The key is\nbehind the planter.'), {
    rule: 'key-location',
    line: 2,
    column: 8
  });
  const blocked = await overlayAsk('explain', { selection: 'fictional-test-value' }, 'API key:');
  assert.ok('error' in blocked);
  assert.match(blocked.error, /combined instruction/);
  assert.doesNotMatch(blocked.error, /fictional-test-value/);
});
