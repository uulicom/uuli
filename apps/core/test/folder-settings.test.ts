import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';

useThrowawayHome('folder-settings', { scan: true });
const home = process.env.UULI_SCAN_HOME!;
const project = join(home, 'Orchard');
const bin = join(home, 'bin');
mkdirSync(bin);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const profileDir = join(home, '.claude');
mkdirSync(profileDir);
writeFileSync(join(profileDir, 'settings.json'), '{}');
writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { memory } = await import('@uuli/memory');
const { folderSettings } = await import('../src/lib/server/live/folder-settings.ts');
const { createChat } = await import('../src/lib/server/chats.ts');
const { listFolders } = await import('../src/lib/server/chat-folders.ts');
const { folderDefaults, saveDefaults } = await import('../src/lib/server/folder-defaults.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const mem = await memory();
const agent = { cli: 'claude' as const, profileDir };
await mem.setSetting('access', {
  liveReads: true,
  liveWrites: true,
  agent,
  aiReadsText: true,
  folders: [],
  sources: {}
});
const chat = (await createChat({})).id;
const line = crypto.randomUUID();
await mem.db.query(
  "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you','Set up Orchard')",
  [line, chat]
);
const signal = new AbortController().signal;
const decisions: string[] = [];
const turn = { chat, list: { line }, agent, signal, mode: 'auto' } as LiveTurn;
turn.decision = (text) => decisions.push(text);
const call = (input: Parameters<typeof folderSettings>[1]) => folderSettings(turn, input, signal);
const path = '~/Orchard';
mkdirSync(join(project, '.git'), { recursive: true });
writeFileSync(
  join(project, 'package.json'),
  JSON.stringify({ workspaces: ['apps/*', '../outside'], scripts: { 'dev:all': 'hidden body' } })
);
for (const dir of ['apps/shop', 'apps/api', '../outside']) {
  mkdirSync(join(project, dir), { recursive: true });
  writeFileSync(
    join(project, dir, 'package.json'),
    JSON.stringify({ scripts: { dev: 'hidden body', deploy: 'hidden body' } })
  );
}
symlinkSync(join(home, 'outside'), join(project, 'apps/link'));
writeFileSync(join(project, 'apps/shop/.env.local'), 'ORCHARD_KEY=hidden');
const config = {
  name: 'Store',
  install: 'npm ci',
  browser: 'Safari',
  services: [
    { name: 'Shop', command: 'cd apps/shop && npm run dev', files: ['apps/shop/.env.local'] }
  ]
} as const;
async function review(allow: boolean, before?: () => Promise<unknown>) {
  for (let i = 0; i < 200 && !permitAsks().length; i++) await wait(20);
  const card = permitAsks()[0];
  assert.ok(card?.local?.folderSettings);
  await before?.();
  assert.ok(answerPermit(card.id, card.code, allow));
  return card;
}
test('one changed workspace ranks first and discovery never includes values, bodies or linked packages', async () => {
  const got = await call({
    action: 'inspect',
    project: path,
    changedPaths: ['apps/shop/src/index.ts']
  });
  const text = JSON.stringify(got);
  assert.match(text, /apps\/shop/);
  assert.doesNotMatch(text, /hidden|deploy|outside|apps\/link/);
  const scripts = got.lines.find((l) => l.passage?.head?.endsWith('scripts'))!;
  assert.equal(JSON.parse(scripts.passage!.passage)[0].command, config.services[0].command);
  assert.equal(permitAsks().length, 0);
});
test('Auto requires a review, saves an isolated launch and protects a simultaneous edit', async () => {
  const input = {
    action: 'propose' as const,
    create: 'Orchard',
    project: path,
    configurations: [
      structuredClone({
        ...config,
        services: [{ ...config.services[0], files: [...config.services[0].files] }]
      })
    ],
    profile: 'claude',
    mode: 'auto' as const,
    connectors: true
  };
  assert.equal((await folderSettings({ ...turn, mode: 'plan' }, input, signal)).refused, true);
  const declined = call(input);
  const card = await Promise.race([
    review(false),
    declined.then((x) => {
      throw Error(JSON.stringify(x));
    })
  ]);
  assert.doesNotMatch(JSON.stringify(card.fields), /hidden/);
  assert.match(JSON.stringify(card.fields), /apps\/shop\/\.env.local/);
  assert.equal((await declined).refused, true);
  assert.equal((await listFolders()).length, 0);
  assert.deepEqual(decisions, []);
  const approved = call(input);
  await review(true);
  assert.equal((await approved).actionOutcome, 'changed');
  const { id } = (await listFolders())[0];
  const old = await folderDefaults(id);
  assert.equal(old.isolated, true);
  assert.equal(old.choice?.mode, 'auto');
  assert.equal(old.connectors, true);
  assert.ok(old.development);
  const stale = call({ action: 'propose', folder: 'Orchard', mode: 'ask' });
  await review(true, () => saveDefaults(id, { ...old, connectors: false }));
  assert.equal((await stale).actionOutcome, undefined);
  assert.deepEqual(decisions, ['You approved saving “Store” in Folder Settings.']);
  assert.equal((await folderDefaults(id)).connectors, false);
  assert.equal((await folderDefaults(id)).choice?.mode, 'auto');
  const invalid = await call({
    ...input,
    configurations: [
      { ...config, services: [{ ...config.services[0], files: ['../outside/.env'] }] }
    ],
    create: 'Other'
  });
  assert.equal(invalid.actionOutcome, undefined);
  assert.equal(permitAsks().length, 0);
});

async function rpc(token: string, method: string, params?: Record<string, unknown>, scope = '') {
  return handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local' + scope, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
    })
  );
}

const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
test('the provider receives ranked scripts through the gated chat tool', async () => {
  const access = {
    agent,
    sources: {},
    folders: [],
    liveReads: true,
    liveWrites: true,
    aiReadsText: true
  };
  const active = openTurn({
    agent,
    chat,
    access,
    firstLine: 1,
    now: new Date(),
    list: { chat, line, done: [], own: { text: 'Set up Orchard', sentences: [], quoted: [] } }
  })!;
  try {
    const body = await (
      await rpc(active.token, 'tools/call', {
        name: 'folder_settings',
        arguments: { action: 'inspect', project: path, changedPaths: ['apps/shop/index.ts'] }
      })
    ).json();
    assert.equal(body.result._meta['uuli/outcome'], 'read');
    const answer = body.result.content.map((c: { text: string }) => c.text).join(' ');
    assert.match(answer, /apps\/shop/);
    assert.doesNotMatch(answer, /hidden body|ORCHARD_KEY/);
  } finally {
    closeTurn(active);
  }
});
