import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { before, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const base = useThrowawayHome('project-discovery', { scan: true });
const home = join(base, 'home');
const { memory } = await import('@uuli/memory');
const { POST } = await import('../src/routes/api/projects/discover/+server.ts');
const { sessionDraft } = await import('../src/lib/chats/project-discovery.ts');
const access: AccessChoice = {
  aiReadsText: true,
  liveReads: true,
  sources: { agents: true },
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false },
  agent: { cli: 'codex' },
  folders: [],
  titlesOnly: ['~/personal']
};
const id = 'f4ff9539-c235-4572-a049-9a8101ccbb04';
const path = join(home, 'work', 'spring');
function put(file: string, body: object) {
  const dest = join(home, file);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, JSON.stringify(body) + '\n');
}
function discover(value: object = {}) {
  return POST({
    request: new Request('http://localhost/api/projects/discover', {
      method: 'POST',
      body: JSON.stringify(value)
    })
  });
}

before(async () => {
  mkdirSync(path, { recursive: true });
  mkdirSync(join(home, 'play/spring'), { recursive: true });
  mkdirSync(join(home, 'personal'), { recursive: true });
  mkdirSync(join(home, '.secret'), { recursive: true });
  symlinkSync(join(home, '.secret'), join(home, 'public'), 'junction');
  for (const [i, cwd] of [
    path,
    path,
    home,
    join(home, 'missing'),
    join(home, 'personal'),
    join(home, 'public'),
    base,
    'work/spring',
    join(home, '.secret')
  ].entries()) {
    put('.claude/projects/spring/claude' + i + '.jsonl', {
      cwd,
      type: 'user',
      message: { content: 'PRIVATE MESSAGE' }
    });
  }
  put('.claude/projects/spring/claude0/subagents/agent-child.jsonl', {
    cwd: join(home, 'play/spring')
  });
  put('.codex/sessions/2026/12/23/rollout-' + id + '.jsonl', {
    type: 'session_meta',
    payload: { cwd: path, instructions: 'private instructions' }
  });
  put(
    '.grok/sessions/' +
      encodeURIComponent(join(home, 'play/spring')) +
      '/grok-session/updates.jsonl',
    {}
  );
  // Identical IDs across providers cannot safely be referenced by the chat tool.
  put('.claude/projects/spring/cursor-123.jsonl', { cwd: path });
  put('.cursor/projects/spring/agent-transcripts/cursor-123.jsonl', { cwd: path });
  put('.gemini/antigravity-cli/brain/agy-session/.system_generated/logs/transcript.jsonl', {
    cwd: path
  });
  await (await memory()).setSetting('access', access);
});

test('matches only verified working folders and shows no transcript or session identifiers', async () => {
  const response = await discover();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.equal(data.status, 'ready');
  assert.deepEqual(data.projects.map((p: { path: string }) => p.path).sort(), [
    '~/play/spring',
    '~/work/spring'
  ]);
  assert.deepEqual(
    data.projects.find((p: { path: string }) => p.path === '~/work/spring').providers.sort(),
    ['Claude Code', 'Codex']
  );
  assert.deepEqual(
    data.projects.find((p: { path: string }) => p.path === '~/play/spring').providers,
    ['Grok Build']
  );
  assert.deepEqual(data.manual.sort(), ['Antigravity', 'Cursor']);
  assert.deepEqual(data.sessions, []);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|claude0|secret|f4ff9539|instructions/);
});

test('a session request returns only the selected folder’s references for a removable draft', async () => {
  const result = await (await discover({ path: '~/work/spring' })).json();
  assert.deepEqual(result.projects, []);
  assert.deepEqual(result.sessions.map((s: { id: string }) => s.id).sort(), [
    'claude0',
    'claude1',
    id
  ]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|instructions|\.jsonl/);
  const draft = sessionDraft(result.sessions.find((s: { id: string }) => s.id === id));
  assert.ok(draft.includes(id));
  assert.match(draft, /read_ai_session/);
  assert.deepEqual((await (await discover({ path: '~/personal' })).json()).sessions, []);
});

test('private mode, AI session source and file permissions are checked for every request', async () => {
  const mem = await memory();
  for (const changes of [{ privateMode: true }, { liveReads: false }, { sources: {} }]) {
    await mem.setSetting('access', { ...access, ...changes });
    assert.equal((await (await discover()).json()).status, 'disabled');
  }
  await mem.setSetting('access', { ...access, aiReadsText: false });
  assert.equal((await (await discover({ path: '~/work/spring' })).json()).status, 'disabled');
  await mem.setSetting('access', access);
});

test('invalid inputs cannot supply profile locations or request transcript bodies', async () => {
  for (const body of [{ profile: home }, { path: 123 }, { includeMessages: true }]) {
    await assert.rejects(discover(body), { status: 400 });
  }
});
