import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('catalog', { scan: true, closeMemory: true });
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { localCatalog, matchingTools } = await import('../src/lib/server/ai/local-catalog.ts');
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
    liveInstalls: true,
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
    const { compactSchema } = await import('../src/lib/server/tool-schema.ts');
    const add = before?.spec.tools.find((t) => t.name === 'add_item');
    assert.ok(add);
    assert.match(
      JSON.stringify(compactSchema(add.inputSchema)),
      /Copy the user's own unquoted words this turn authorizing this exact change now, exactly/
    );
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
    if (process.platform === 'darwin') {
      for (const name of ['inspect_git', 'pull_request']) {
        assert.equal(tools.find((t) => t.name === name)?.deferLoading, false, name);
      }
    }
    const coding = (await localCatalog(turn, true))!;
    const compact = coding.spec.tools;
    for (const name of [
      'delete_file',
      'move_file',
      'list_checks',
      'run_check',
      'commit',
      'draft',
      'write_file',
      'edit_file'
    ]) {
      const full = tools.find((t) => t.name === name),
        short = compact.find((t) => t.name === name);
      assert.equal(!!short, !!full, name);
      if (process.platform === 'darwin') assert.ok(short, name);
      if (short && (name === 'write_file' || name === 'edit_file')) {
        assert.match(short.description, /approval/i);
        assert.match(JSON.stringify(short.inputSchema), /unquoted.*4\+/);
      }
    }
    const install = tools.find((t) => t.name === 'install_tool');
    if (process.platform === 'darwin') assert.ok(install);
    if (install) assert.doesNotMatch(JSON.stringify(install.inputSchema), /"because"|"said"/);
    for (const name of [
      'spawn_worker',
      'message_worker',
      'check_workers',
      'control_workers',
      'request_access_review'
    ]) {
      for (const list of [tools, compact])
        assert.equal(list.find((t) => t.name === name)?.deferLoading, false, name);
    }
    assert.match(
      tools.find((t) => t.name === 'folder_settings')!.description,
      /one sandboxed service.*omit port/
    );
    assert.match(tools.find((t) => t.name === 'dev_server')!.description, /continue this turn/);
    assert.ok(tools.some((t) => t.deferLoading));

    // This throwaway chat has no project or launch configuration.
    for (const action of ['start', 'restart']) {
      const args = { action, configuration: 'Missing' };
      write.previewIntent = undefined;
      const missing = await coding.call('dev_server', args, turn.signal);
      assert.equal(missing.isError, true);
      assert.match(missing.content![0].text!, /Unknown launch configuration/);
      assert.equal(missing._meta?.['uuli/launchPrecondition'], true);
      write.previewIntent = { declined: true };
      const declined = await coding.call('dev_server', args, turn.signal);
      assert.equal(declined.isError, true);
      assert.match(declined.content![0].text!, /declined/);
      assert.equal(declined._meta?.['uuli/launchPrecondition'], undefined);
    }
  } finally {
    closeTurn(turn);
  }
});

test('schema compaction preserves fields named like annotations and literal objects', async () => {
  const { compactSchema } = await import('../src/lib/server/tool-schema.ts');
  const literal = { description: 'literal', title: 'title' };
  const schema = {
    type: 'object',
    required: ['description'],
    additionalProperties: false,
    properties: {
      description: { type: 'string', enum: ['one', 'two'], description: 'verbose' },
      title: { const: literal },
      items: { type: 'array', items: { enum: [literal] } }
    }
  };
  const result = compactSchema({ ...schema, $schema: 'draft', description: 'verbose' });
  assert.deepEqual(result, { ...schema, description: 'verbose' });
  assert.equal(schema.properties.description.description, 'verbose');
});

test('keyword loading is selective while explicit tool lists are complete', () => {
  const names = [
    'read_file',
    'list_items',
    'read_calendar',
    'make_document',
    'install_tool',
    ...Array.from({ length: 77 }, (_, i) => 'read_data_' + i)
  ];
  const tools = names.map((name) => ({ name }));
  const match = (q: unknown) => matchingTools(tools, q).map((t) => t.name);
  assert.deepEqual(match('read a file'), ['read_file']);
  assert.deepEqual(match('listItems'), ['list_items']);
  assert.deepEqual(match('read-calendar'), ['read_calendar']);
  assert.deepEqual(match('listItems;read-calendar'), ['list_items', 'read_calendar']);
  assert.deepEqual(match('could you please look at my list items'), ['list_items']);
  assert.deepEqual(match('a the and to do'), []);
  assert.deepEqual(match('write-file'), []);
  assert.deepEqual(match(null), []);
  assert.equal(match('read').length, 5);
  assert.equal(match('read cal')[0], 'read_calendar');
  assert.deepEqual(match(names.join(', ')), names);
});

test('local and ACP permission tool accepts only known IDs and never grants them', async () => {
  for (const cli of ['acp', 'ollama', 'lmstudio'] as const) {
    const agent = { cli };
    const access = { agent, aiReadsText: true, liveReads: true, sources: {}, folders: [] };
    await (await (await import('@uuli/memory')).memory()).setSetting('access', access);
    const turn = openTurn({
      agent,
      access,
      chat: crypto.randomUUID(),
      firstLine: 1,
      now: new Date()
    })!;
    try {
      for (const compact of [false, true]) {
        const catalog = (await localCatalog(turn, compact))!;
        assert.ok(catalog.spec.tools.some((t) => t.name === 'request_permission'));
        const request = (permissions: string[]) =>
          catalog.call('request_permission', { permissions }, turn.signal);
        assert.ok((await request(['unknown'])).isError);
        assert.match(JSON.stringify(await request(['liveWrites'])), /Permission button queued/);
        assert.deepEqual([...(turn.requestedPermissions ?? [])], ['liveWrites']);
        assert.ok(!turn.write);
      }
    } finally {
      closeTurn(turn);
    }
  }
});

test('a foreground inline switch exposes folder settings and routes it through the write gate', async () => {
  const access = { agent, aiReadsText: true, liveReads: true, sources: {}, folders: [] };
  const chat = crypto.randomUUID();
  const { ownWords } = await import('#lib/server/chat/own-words.ts');
  const turn = openTurn({
    agent,
    access,
    chat,
    firstLine: 1,
    now: new Date(),
    list: { chat, line: crypto.randomUUID(), own: ownWords(''), done: [] }
  })!;
  try {
    const called: string[] = [];
    turn.switches = {
      answered: new Set(),
      request: async (name) => {
        called.push(name);
        return { refusal: 'Declined.' };
      }
    };
    const catalog = await localCatalog(turn);
    assert.ok(catalog?.spec.tools.some((t) => t.name === 'folder_settings'));
    await catalog!.call('folder_settings', { action: 'inspect' }, turn.signal);
    assert.deepEqual(called, ['folder_settings']);
  } finally {
    closeTurn(turn);
  }
});
