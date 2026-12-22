import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('catalog', { scan: true, closeMemory: true });
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { localCatalog } = await import('../src/lib/server/ai/local-catalog.ts');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
const agent = { cli: 'claude' as const };
test('deferred tools still require the current turn and the approved scope', async () => {
  const access = { aiReadsText: true, liveReads: true, sources: {}, folders: [], agent };
  const mem = await (await import('@uuli/memory')).memory();
  await mem.setSetting('access', access);
  const turn = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  const controller = new AbortController();
  try {
    const catalog = await localCatalog(turn);
    assert.ok(catalog);
    assert.ok(!catalog.spec.tools.some((t) => t.name === 'capability_help'));
    assert.equal(catalog.spec.tools.find((t) => t.name === 'read_file')?.deferLoading, false);
    assert.ok(catalog.spec.tools.some((t) => t.deferLoading));
    assert.ok(!catalog.spec.tools.some((t) => t.name === 'write_file'));
    assert.ok(!JSON.stringify(catalog.spec).includes(turn.token));
    assert.equal((await catalog.call('write_file', {}, controller.signal)).isError, true);
    closeTurn(turn);
    assert.equal(
      (await catalog.call('read_file', { path: 'test' }, controller.signal)).isError,
      true
    );
  } finally {
    closeTurn(turn);
  }
});

test('worktrees surface managed previews without adding tools to other chats', async () => {
  const access = {
    aiReadsText: true,
    liveReads: true,
    liveWrites: true,
    sources: {},
    folders: [],
    agent
  };
  const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
  const chat = crypto.randomUUID();
  const turn = openTurn({
    chat,
    agent,
    access,
    firstLine: 1,
    now: new Date(),
    list: { chat, line: crypto.randomUUID(), own: ownWords(''), done: [] }
  })!;
  try {
    const before = await localCatalog(turn);
    assert.equal(before?.spec.tools.find((t) => t.name === 'folder_settings')?.deferLoading, true);
    assert.ok(!before?.spec.tools.some((t) => t.name === 'dev_server'));
    turn.canStartChats = true;
    const write = turn.write!;
    write.session = { chat, folder: root, worktree: { folder: root } } as typeof write.session;
    write.macCommand = { signal: turn.signal, decision: () => {} };
    const tools = (await localCatalog(turn))!.spec.tools;
    for (const name of ['folder_settings', 'dev_server']) {
      assert.equal(tools.find((t) => t.name === name)?.deferLoading, false, name);
    }
    const compact = (await localCatalog(turn, true))!.spec.tools;
    for (const name of ['handoff_work', 'handoff_status']) {
      for (const list of [tools, compact])
        assert.equal(list.find((t) => t.name === name)?.deferLoading, false, name);
    }
    assert.match(
      tools.find((t) => t.name === 'folder_settings')!.description,
      /one sandboxed service.*omit port/
    );
    assert.match(tools.find((t) => t.name === 'dev_server')!.description, /continue this turn/);
    assert.ok(tools.some((t) => t.deferLoading));
  } finally {
    closeTurn(turn);
  }
});
