import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatFaces, chatStarters, type SidebarFace } from '../src/lib/shell/chat-agents.ts';
import { starterAgents } from '../src/lib/server/workflows/builtins.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('agent-navigation', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { GET } = await import('../src/routes/api/agents/faces/+server.ts');
const chat = {
  id: 'example',
  folder_id: 'a',
  context: 'agent:builtin-pm',
  title: 'New chat',
  updated_at: 'now'
};

test('the chat picker prioritizes recent public agents in this folder and never repeats an agent', () => {
  const agents = starterAgents([{ cli: 'codex', mode: 'plan' }], 'now');
  const local = { ...agents[0], id: 'alpha', folderId: 'a' };
  const team = [...agents, local];
  const recent = [
    { ...chat, context: 'agent:builtin-builder', private: true },
    { ...chat, context: 'agent:builtin-reviewer', archived_at: 'now' },
    { ...chat, context: 'agent:builtin-builder', folder_id: 'b' },
    { ...chat, context: 'agent:alpha' },
    { ...chat, context: 'agent:builtin-architect' },
    { ...chat, context: 'agent:alpha' }
  ];
  assert.deepEqual(
    chatStarters(team, recent, 'a').map((a) => a.id),
    ['alpha', 'builtin-architect', 'builtin-pm', 'builtin-builder', 'builtin-reviewer']
  );
  assert.deepEqual(
    chatStarters(team, recent).map((a) => a.id),
    ['builtin-pm', 'builtin-builder', 'builtin-reviewer', 'builtin-architect']
  );
});

test('sidebar avatars follow saved identities and guests, respecting private chats and folder moves', async () => {
  const mem = await memory();
  await mem.db
    .exec(`insert into agents(id,name,slug,role,scope,folder_id,icon,target,instructions) values
    ('builtin-pm','Mara','pm','pm','global',null,'initials','{}','Private style'),
    ('local','Rin','rin','custom','folder','a','initials','{}','Private notes')`);
  const result = await GET();
  const data: SidebarFace[] = await result.json();
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.ok(
    data.every((a) =>
      Object.keys(a).every((key) => ['id', 'name', 'icon', 'folderId'].includes(key))
    )
  );
  const byId = new Map(data.map((a) => [a.id, a]));
  const row = { ...chat, guestIds: ['local', 'local', 'builtin-architect', 'missing'] };
  assert.deepEqual(
    chatFaces(chat, byId).map((a) => a.name),
    ['Mara']
  );
  assert.deepEqual(
    chatFaces(row, byId).map((a) => a.name),
    ['Mara', 'Rin', 'Leo']
  );
  assert.deepEqual(
    chatFaces({ ...row, folder_id: 'b' }, byId).map((a) => a.name),
    ['Mara', 'Leo']
  );
  assert.deepEqual(chatFaces({ ...row, private: true }, byId), []);
  assert.deepEqual(chatFaces({ ...row, context: null }, byId), []);
  assert.deepEqual(
    chatFaces({ ...chat, context: 'handoff:parent', agentId: 'local' }, byId).map((a) => a.name),
    ['Rin']
  );
  assert.deepEqual(
    chatFaces({ ...chat, context: 'handoff:parent', agentId: 'local', private: true }, byId),
    []
  );
});

test('the palette lists active names and roles without agent instructions or portraits', async () => {
  const mem = await memory();
  await mem.db
    .exec(`insert into agents(id,name,slug,role,scope,icon,target,instructions,deleted_at) values
    ('builtin-reviewer','Scout','reviewer','review','global','initials','{}','Private style',now())`);
  const rows = await (
    await GET({ url: new URL('http://localhost/api/agents/faces?palette') })
  ).json();
  assert.ok(!rows.some((a: { id: string }) => a.id === 'builtin-reviewer'));
  assert.deepEqual(
    rows.find((a: { name: string }) => a.name === 'Byte'),
    { id: 'builtin-builder', name: 'Byte', role: 'Builder' }
  );
  assert.doesNotMatch(JSON.stringify(rows), /Private style|Private notes|initials|portrait/);
});
