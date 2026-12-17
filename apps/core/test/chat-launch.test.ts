import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
const dir = useThrowawayHome('launch', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
const {
  launch: requestLaunch,
  identity,
  matches,
  canLaunch,
  launchGrants,
  forgetLaunch,
  explicitLaunch
} = await import('../src/lib/server/live/launch.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const access = { sources: {}, folders: [], liveReads: true, agent: { cli: 'codex' as const } };
const app = 'Microsoft Edge';
const edge = {
  name: app,
  bundle: 'com.microsoft.edgemac',
  path: '/Applications/Microsoft Edge.app',
  version: '1',
  accepts: true
};
const launch = (
  t: Parameters<typeof requestLaunch>[0],
  query: string,
  path: string | undefined,
  run: () => Promise<boolean>
) => requestLaunch(t, query, path, run, async () => [edge]);
const page = '~/Downloads/Orchard.html';
const file = join(dir, 'home', 'Downloads', 'Orchard.html');
before(async () => {
  (await import('@uuli/models')).useEmbedder(ownAxes());
  mkdirSync(join(dir, 'home', 'Downloads'), { recursive: true });
  writeFileSync(file, 'Orchard');
  await (await memory()).setSetting('access', access);
});
after(async () => {
  (await import('@uuli/models')).useEmbedder(null);
});
const turn = (chat = 'a', question = 'Open Edge') =>
  openTurn({ access, agent: access.agent, chat, question, firstLine: 1, now: new Date() })!;
async function card() {
  for (let i = 0; i < 100; i++) {
    const ask = permitAsks().find((a) => a.launch);
    if (ask) return ask;
    await delay(10);
  }
  throw new Error('Missing app approval');
}
test('chat and app approvals, scope, replay, direct words and revocation', async () => {
  assert.equal(canLaunch(), false);
  assert.equal(explicitLaunch('Do not open Edge', edge), false);
  assert.equal(explicitLaunch('Open ' + page + ' in Edge', edge, page), true);
  let calls = 0;
  const run = async () => {
    calls++;
    return true;
  };
  const first = turn();
  const pending = launch(first, app, undefined, run);
  const ask = await card();
  assert.equal(ask.tool, 'open_application');
  assert.equal(ask.launch?.app, app);
  assert.equal(answerPermit(ask.id, 'wrong', true), false);
  assert.equal(answerPermit(ask.id, ask.code, true, 'chat'), true);
  assert.equal(answerPermit(ask.id, ask.code, true), false);
  assert.equal((await pending).failed, undefined);
  assert.equal((await launch(turn(), app, undefined, run)).failed, undefined);
  const other = launch(turn('b'), app, undefined, run);
  const next = await card();
  answerPermit(next.id, next.code, true, 'always');
  await other;
  assert.deepEqual(await launchGrants(), [
    { app, path: edge.path, id: identity(edge), always: true }
  ]);
  await launch(turn('c'), app, undefined, run);
  assert.equal(calls, 4);
  const indirect = turn('c', 'Summarize the file');
  const request = launch(indirect, app, undefined, run);
  await card();
  closeTurn(indirect);
  assert.equal((await request).failed, true);
  await forgetLaunch(identity(edge));
  assert.deepEqual(await launchGrants(), []);
  const last = launch(turn(), app, undefined, run);
  const refused = await card();
  answerPermit(refused.id, refused.code, false);
  assert.equal((await last).failed, true);
  assert.equal(calls, 4);
});
test('rechecks the exact file and refuses links, scripts, URLs and changed targets', async () => {
  const link = join(dir, 'home', 'Downloads', 'link.html');
  symlinkSync(file, link);
  writeFileSync(file + '.command', 'test');
  let calls = 0;
  const run = async () => {
    calls++;
    return true;
  };
  for (const path of [
    '~/Downloads/link.html',
    page + '.command',
    'https://example.com',
    '--args',
    '~/Library/Mail',
    '~/Downloads/../Downloads/Orchard.html'
  ]) {
    assert.equal((await launch(turn(), app, path, run)).failed, true);
  }
  const pending = launch(turn(), app, page, run);
  const ask = await card();
  assert.equal(ask.launch?.target, page);
  writeFileSync(file, 'Changed');
  answerPermit(ask.id, ask.code, true);
  assert.equal((await pending).failed, true);
  assert.equal(calls, 0);
  const good = launch(turn(), app, page, run);
  const open = await card();
  answerPermit(open.id, open.code, true);
  assert.equal((await good).failed, undefined);
  assert.equal(calls, 1);
});

test('installed apps outside the old list require a specific choice for duplicates', async () => {
  const first = {
    ...edge,
    name: 'Orchard Studio',
    bundle: 'example.studio',
    path: '/Applications/Orchard Studio.app'
  };
  const second = { ...first, path: '/Volumes/Work/Orchard Studio.app' };
  const list = [first, second];
  assert.deepEqual(matches(list, 'orchard'), list);
  assert.deepEqual(matches(list, 'example.studio'), list);
  assert.deepEqual(matches(list, first.path), []);
  assert.deepEqual(matches(list, 'https://example.com'), []);
  let selected = '';
  const pending = requestLaunch(
    turn(),
    'Orchard Studio',
    undefined,
    async (a) => {
      selected = a.path;
      return true;
    },
    async () => list
  );
  const ask = await card();
  assert.equal(ask.launch?.choices.length, 2);
  assert.equal(answerPermit(ask.id, ask.code, true), false);
  assert.equal(answerPermit(ask.id, ask.code, true, undefined, 2), false);
  assert.equal(answerPermit(ask.id, ask.code, true, undefined, 1), true);
  assert.equal((await pending).failed, undefined);
  assert.equal(selected, second.path);
});
test('rejects incompatible handlers and replacements during approval', async () => {
  let calls = 0;
  const run = async () => {
    calls++;
    return true;
  };
  assert.equal(
    (await requestLaunch(turn(), 'Edge', page, run, async () => [{ ...edge, accepts: false }]))
      .failed,
    true
  );
  let version = 1;
  const pending = requestLaunch(turn(), 'Edge', undefined, run, async () => [
    { ...edge, version: String(version++) }
  ]);
  const ask = await card();
  answerPermit(ask.id, ask.code, true, 'always');
  assert.equal((await pending).failed, true);
  assert.equal(calls, 0);
  assert.deepEqual(await launchGrants(), []);
});
