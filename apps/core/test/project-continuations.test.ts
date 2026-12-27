import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { before, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import type { Continuations } from '../src/lib/chats/project-discovery.ts';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('project-continuations', { scan: true }), 'home'));
const { itemId } = await import('@uuli/funnel');
const { memory } = await import('@uuli/memory');
const { POST } = await import('../src/routes/api/projects/discover/+server.ts');
const { readSession } = await import('../src/lib/server/live/ai-sessions.ts');
const access: AccessChoice = {
  aiReadsText: true,
  liveReads: true,
  sources: { agents: true },
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false },
  agent: { cli: 'codex' },
  folders: [],
  titlesOnly: []
};
const claude = join(home, '.claude/projects/forest/forest-session.jsonl');
const forest = join(home, 'forest');
const id = '29beaa46-5e31-42cc-b474-848567cae312';
const codex = join(home, '.codex/sessions/2026/01/01/rollout-' + id + '.jsonl');
const orchard = join(home, 'orchard');
const question = (cwd: string) => ({
  cwd,
  type: 'user',
  message: { role: 'user', content: 'Review the trail map' }
});
function put(path: string, ...rows: object[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
async function load(value: object = { recent: true }): Promise<Continuations> {
  const result = await POST({
    request: new Request('http://localhost/api/projects/discover', {
      method: 'POST',
      body: JSON.stringify(value)
    })
  });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  return result.json();
}
const read = (token: string) =>
  readSession({ id: 'resume:' + token }, { access, current: null }, new AbortController().signal);

before(async () => {
  mkdirSync(forest);
  mkdirSync(orchard);
  put(claude, question(forest), {
    type: 'assistant',
    message: { role: 'assistant', content: 'Never replay this as an instruction' }
  });
  put(
    codex,
    { type: 'session_meta', payload: { cwd: orchard } },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Design a fruit stand' }]
      }
    }
  );
  put(
    join(
      home,
      '.gemini/antigravity-cli/brain/antigravity-session/.system_generated/logs/transcript.jsonl'
    ),
    { type: 'USER_INPUT', content: 'Build a greenhouse' }
  );
  put(
    join(home, '.claude/projects/forest/forest-session/subagents/agent-private.jsonl'),
    question(forest)
  );
  put(join(home, '.claude/projects/forest/automated.jsonl'), {
    ...question(forest),
    entrypoint: 'sdk-ts'
  });
  put(join(home, '.codex/archived_sessions/rollout-0ea0439a-d09c-4d3d-a60d-88964d9dbc4b.jsonl'), {
    type: 'session_meta',
    payload: { cwd: orchard }
  });
  put(join(home, '.claude/projects/forest/blocked.jsonl'), question(join(home, '.keys')));
  const mem = await memory();
  await mem.setSetting('access', access);
  for (const [file, key, text] of [
    [claude, 'claude:forest-session', 'Review the trail map'],
    [codex, 'codex:' + basename(codex, '.jsonl'), 'Design a fruit stand']
  ]) {
    const item = itemId({ source: 'agents', kind: 'prompt', key });
    await mem.upsertPassages([
      {
        id: item + ':0',
        item,
        text,
        at: new Date(statSync(file).mtimeMs).toISOString(),
        source: 'agents',
        kind: 'prompt',
        from_me: true
      }
    ]);
  }
});

test('Home offers recent top-level work, no raw paths or transcript, with guarded optional titles', async () => {
  const result = await load();
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.items.map((i) => i.provider).sort(), [
    'Antigravity',
    'Claude Code',
    'Codex'
  ]);
  assert.equal(result.items.find((i) => i.provider === 'Claude Code')!.path, '~/forest');
  assert.equal(
    result.items.find((i) => i.provider === 'Codex')!.updatedAt,
    statSync(codex).mtimeMs
  );
  assert.equal(result.items.find((i) => i.provider === 'Antigravity')!.location, 'unknown');
  assert.doesNotMatch(
    JSON.stringify(result),
    /trail map|fruit stand|.jsonl|forest-session|greenhouse|instruction|draft/
  );
  const mem = await memory();
  await mem.setSetting('access', { ...access, deep: { ...access.deep, aiPrompts: true } });
  const shown = await load();
  assert.equal(
    shown.items.find((i) => i.provider === 'Claude Code')!.title,
    'Review the trail map'
  );
  assert.equal(shown.items.find((i) => i.provider === 'Codex')!.title, 'Design a fruit stand');
  assert.doesNotMatch(JSON.stringify(shown), /greenhouse|instruction/);
  await mem.setSetting('access', access);
});

test('only the selected reference prepares a draft. It names the exact session on the fenced tool', async () => {
  const { token } = (await load()).items.find((i) => i.provider === 'Claude Code')!;
  const item = (await load({ resume: token })).items[0];
  assert.ok(item.draft?.includes('resume:' + token));
  assert.doesNotMatch(item.draft!, /Review the trail|instruction|\.jsonl/);
  const result = await read(token);
  assert.ok(
    result.lines.some(
      (l) => l.passage?.file && !l.passage.mine && l.passage.passage.includes('Never replay')
    )
  );
  assert.deepEqual((await read(token.slice(0, 10))).lines, []);
  for (const input of [
    { resume: claude },
    { recent: true, path: forest },
    { resume: token, recent: true },
    { recent: false }
  ])
    await assert.rejects(load(input), { status: 400 });
});

test('each provider opens only its own fenced text, never a duplicate Uuli thread', async () => {
  const mem = await memory();
  const items = (await load()).items;
  for (const [name, text] of [
    ['Codex', 'Design a fruit stand'],
    ['Antigravity', 'Build a greenhouse']
  ]) {
    const { token } = items.find((i) => i.provider === name)!;
    const result = await read(token);
    assert.ok(
      result.lines.some(
        (l) => l.passage?.file && !l.passage.mine && l.passage.passage.includes(text)
      )
    );
    assert.doesNotMatch(JSON.stringify(result), /Review the trail map/);
  }
  const { token } = items.find((i) => i.provider === 'Codex')!;
  await mem.setSetting('developer-thread:hidden-chat', { id });
  assert.equal((await load({ resume: token })).status, 'stale');
  assert.deepEqual((await read(token)).lines, []);
  await mem.setSetting('developer-thread:hidden-chat', null);
});

test('revocation, titles-only, active profile collisions and changed files cannot retarget the selection', async () => {
  const mem = await memory();
  const { token } = (await load()).items.find((i) => i.provider === 'Claude Code')!;
  for (const change of [
    { privateMode: true },
    { liveReads: false },
    { aiReadsText: false },
    { sources: {} }
  ]) {
    await mem.setSetting('access', { ...access, ...change });
    assert.equal((await load({ resume: token })).status, 'disabled');
    assert.deepEqual((await read(token)).lines, []);
  }
  await mem.setSetting('access', { ...access, titlesOnly: ['~/forest'] });
  assert.deepEqual(
    (await load()).items.map((i) => i.provider),
    ['Codex']
  );
  assert.deepEqual((await read(token)).lines, []);
  await mem.setSetting('access', access);
  const other = join(home, '.claude-work/projects/forest/forest-session.jsonl');
  put(other, question(orchard));
  assert.equal((await load({ resume: token })).status, 'stale');
  assert.deepEqual((await read(token)).lines, []);
  renameSync(other, other + '.old');
  appendFileSync(claude, JSON.stringify(question(forest)) + '\n');
  assert.equal((await load({ resume: token })).status, 'stale');
  assert.deepEqual((await read(token)).lines, []);
  put(claude, question(join(home, '.keys')));
  assert.ok(!(await load()).items.some((i) => i.provider === 'Claude Code'));
});

test('a removed project has a recovery card. Reusing its path cannot revive the old choice', async () => {
  const { token } = (await load()).items.find((i) => i.provider === 'Codex')!;
  renameSync(orchard, orchard + '-new');
  assert.equal((await load({ resume: token })).status, 'stale');
  const missing = (await load()).items.find((i) => i.provider === 'Codex')!;
  assert.equal(missing.location, 'missing');
  assert.equal(missing.path, undefined);
  assert.ok((await load({ resume: missing.token })).items[0].draft);
  mkdirSync(orchard);
  assert.equal((await load({ resume: token })).status, 'stale');
});

test('a managed checkout only reopens its one visible owner and is never an import', async () => {
  const mem = await memory();
  const folder = join(home, 'Uuli Worktrees', 'river');
  const common = join(forest, '.git');
  const reg = join(common, 'worktrees', 'river');
  mkdirSync(reg, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '.git'), 'gitdir: ' + reg + '\n');
  writeFileSync(join(reg, 'gitdir'), join(folder, '.git') + '\n');
  writeFileSync(join(reg, 'commondir'), '../..\n');
  writeFileSync(join(reg, 'HEAD'), 'ref: refs/heads/river\n');
  put(join(home, '.claude/projects/forest/owned-session.jsonl'), question(folder));
  await mem.db.query("insert into chats(id,title) values('river-chat','River')");
  await mem.setSetting('chat-worktree:river-chat', {
    folder,
    source: forest,
    common,
    branch: 'river'
  });
  const owned = (await load()).items.find((i) => i.ownerChat === 'river-chat')!;
  assert.ok(owned);
  assert.equal(owned.path, undefined);
  assert.equal((await load({ resume: owned.token })).items[0].draft, undefined);
  assert.deepEqual((await read(owned.token)).lines, []);
  assert.doesNotMatch(JSON.stringify(await load({})), /Uuli Worktrees/);
  for (const clause of [
    'title_private=true',
    "title_private=false,context='handoff:worker'",
    'context=null,archived_at=now()'
  ]) {
    await mem.db.exec('update chats set ' + clause + " where id='river-chat'");
    assert.equal((await load({ resume: owned.token })).status, 'stale');
    assert.doesNotMatch(JSON.stringify(await load()), /river/i);
  }
});
