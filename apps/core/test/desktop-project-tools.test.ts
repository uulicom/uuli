// Exercise the guest MCP catalog with a fictional session and no executable.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';

const home = join(useThrowawayHome('desktop-project-tools', { scan: true }), 'home');
const folder = join(home, 'School Garden');
mkdirSync(folder);
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'win32',
    machine: 'PC',
    available: (id: platform.FeatureId, os: platform.Os = 'win32') => platform.available(id, os)
  }
});
let enabled = true;
let desktop = false;
const homes = await import('../src/lib/server/homes.ts');
mock.module('../src/lib/server/homes.ts', {
  exports: { ...homes, worktreeDesktop: () => desktop }
});
mock.module('../src/lib/server/live/desktop-box.ts', {
  exports: {
    desktopBoxAvailable: () => enabled,
    snapshotProject: () => {
      throw Error('schema checks must never copy a checkout');
    },
    desktopPreviewOwned: () => false,
    runDesktopBox: () => {
      throw Error('schema checks must never run a command');
    }
  }
});
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { memory } = await import('@uuli/memory');

const access = {
  agent: { cli: 'claude' as const },
  aiReadsText: true,
  liveReads: true,
  liveWrites: true,
  liveInstalls: true,
  liveCalendar: true,
  writeFolders: [{ path: folder, kind: 'everyday' as const }],
  sources: { browser: true, files: true, calendar: true },
  folders: [folder],
  deep: {
    messages: true,
    calendar: true,
    mail: true,
    documents: true,
    searches: true,
    aiPrompts: false,
    fullDisk: true
  }
} satisfies import('@uuli/contract').AccessChoice;

async function rpc(token: string, method: string, params?: Record<string, unknown>) {
  const r = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer ' + token,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    })
  );
  assert.equal(r.status, 200);
  return (await r.json()).result;
}

test('a desktop helper permits isolated work without activating installs or Mac authority', async (t) => {
  await (await memory()).setSetting('access', access);
  const turn = openTurn({
    agent: access.agent,
    access,
    chat: 'garden',
    firstLine: 1,
    now: new Date()
  })!;
  t.after(() => closeTurn(turn));
  assert.ok(turn.write);
  turn.write.canPreview = true;
  turn.write.macCommand = { signal: turn.signal, decision: () => {} };
  const names = async () =>
    (await rpc(turn.token, 'tools/list')).tools.map((v: { name: string }) => v.name) as string[];
  const first = await names();
  assert.ok(first.includes('offer_work_session'));
  assert.ok(!first.includes('run_command'));
  turn.write.session = {
    id: 'session',
    chat: 'garden',
    folder,
    shown: folder,
    started: new Date().toISOString(),
    ends: new Date(Date.now() + 60000).toISOString(),
    checks: [],
    commitsFine: null,
    worktree: { folder, branch: 'garden', source: folder, common: folder }
  };
  const list = await names();
  for (const name of ['run_command', 'run_check', 'list_checks', 'dev_server'])
    assert.ok(list.includes(name), name);
  for (const name of [
    'install_tool',
    'request_mac_command',
    'commit',
    'pull_request',
    'folder_settings'
  ])
    assert.ok(!list.includes(name), name);
  desktop = true;
  assert.ok(!(await names()).includes('pull_request'));
  turn.write.session.commandsFine = true;
  const offered = (await rpc(turn.token, 'tools/list')).tools;
  const review = offered.find((tool: { name: string }) => tool.name === 'pull_request');
  assert.deepEqual(review.inputSchema.properties.action.enum, ['open', 'plan', 'status']);
  assert.deepEqual(review.inputSchema.properties.items.items.properties.state.enum, [
    'queued',
    'building'
  ]);
  assert.ok(offered.some((tool: { name: string }) => tool.name === 'commit'));
  for (const name of ['request_mac_command', 'install_tool', 'folder_settings'])
    assert.ok(!(await names()).includes(name));
  const tree = turn.write.session.worktree;
  delete turn.write.session.worktree;
  assert.ok(!(await names()).includes('pull_request'));
  assert.ok(!(await names()).includes('commit'));
  turn.write.session.worktree = tree;
  enabled = false;
  const unavailable = await names();
  for (const name of [
    'run_command',
    'run_check',
    'dev_server',
    'install_tool',
    'commit',
    'pull_request'
  ])
    assert.ok(!unavailable.includes(name), name);
});
