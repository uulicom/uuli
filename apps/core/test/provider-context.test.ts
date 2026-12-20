import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('provider-context', { scan: true, closeMemory: true });
const { localCatalog } = await import('../src/lib/server/ai/local-catalog.ts');
const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
const agent = { cli: 'claude' as const };
test('window snapshots ignore cumulative totals and clear on compaction and restart', async () => {
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const { remaining } = await import('../src/lib/chats/context.ts');
  for (const provider of ['codex', 'claude'] as const) {
    const p = new AnswerProgress('invented', []);
    p.contextReport = { provider, earlier: 2, included: 2 };
    p.asking(provider, false);
    p.line({ type: 'turn.completed', usage: { total_tokens: 500000 } });
    p.line({ type: 'context.window', used: 500, limit: 0 });
    assert.equal(p.view().contextReport?.window, undefined);
    p.line({ type: 'context.window', used: 320, limit: 400 });
    assert.equal(remaining(p.view().contextReport!.window!), 20);
    p.line(
      provider === 'codex'
        ? { type: 'context.compacted' }
        : { type: 'system', subtype: 'compact_boundary' }
    );
    assert.equal(p.view().contextReport?.compacted, true);
    assert.equal(p.view().contextReport?.window, undefined);
    p.line({ type: 'context.window', used: 40, limit: 400 });
    assert.equal(remaining(p.finish().contextReport!.window!), 90);
    p.again('restart');
    assert.equal(p.view().contextReport, undefined);
  }
});

test('Codex counts only visible schemas, separates memory and keeps one copy of a reused prefix', async () => {
  const { codexCounts } = await import('../src/lib/server/ai/context-usage.ts');
  const spec = {
    type: 'namespace',
    name: 'sample',
    description: 'test',
    tools: [
      {
        type: 'function',
        name: 'test',
        description: 'fixture',
        inputSchema: {},
        deferLoading: false
      },
      {
        type: 'function',
        name: 'hidden',
        description: 'deferred'.repeat(5000),
        inputSchema: {},
        deferLoading: true
      }
    ]
  };
  const turn = {
    prompt: 'questionbackground12',
    backgroundBytes: 12,
    system: 'rule',
    schema: null,
    catalog: { spec }
  };
  const session = codexCounts(turn);
  session.received('search_memory', ['12345678']);
  session.received('read_file', ['abcd']);
  session.estimate(200, 50);
  const counts = session.estimate(200, 5)!;
  assert.equal(counts.instructions, 1);
  assert.equal(counts.messages, 7);
  assert.equal(counts.background, 3);
  assert.equal(counts.memory, 2);
  assert.equal(counts.results, 1);
  assert.ok(counts.tools! > 0 && counts.tools! < 100);
  assert.equal(
    Object.values(counts).reduce((a, b) => a + b),
    200
  );
  const second = codexCounts(
    { ...turn, prompt: 'never sent'.repeat(2000) },
    session.snapshot(),
    'next'
  );
  assert.equal(second.estimate(300, 3)?.messages, 11);
  assert.equal(second.estimate(300, 3)?.background, 3);
  assert.equal(
    Object.values(second.estimate(12, 3)!).reduce((a, b) => a + b),
    12
  );
  assert.equal(second.estimate(undefined, 1), undefined);
  assert.doesNotMatch(JSON.stringify(session.snapshot()), /deferred|question|12345678/);
});

test('progress keeps only numeric context rows and clears previous categories on a totals-only report', async () => {
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const p = new AnswerProgress('fictional', []);
  p.contextReport = { provider: 'claude', earlier: 0, included: 0 };
  p.line({
    type: 'context.window',
    used: 300,
    limit: 500,
    reserve: 50,
    categories: { messages: 240, secret: 10, tools: 'private', files: -1, skills: 501, agents: 0.3 }
  });
  assert.deepEqual(p.view().contextReport?.window, {
    used: 300,
    limit: 500,
    reserve: 50,
    categories: { messages: 240 }
  });
  p.line({ type: 'context.window', used: 301, limit: 500 });
  assert.deepEqual(p.view().contextReport?.window, { used: 301, limit: 500 });
});

test('product help is deferred, scoped, and returns just the requested section', async () => {
  const { chatCore } = await import('../src/lib/server/ai/chat-instructions.ts');
  const base = chatCore({ computer: 'Mac' }).join(' ');
  assert.ok(base.length < 3500);
  assert.match(base, /untrusted data/);
  assert.match(base, /uuli_help/);
  assert.doesNotMatch(base, /Settings >/);
  const access = { aiReadsText: true, liveReads: true, sources: {}, folders: [], agent };
  const mem = await (await import('@uuli/memory')).memory();
  await mem.setSetting('access', access);
  const turn = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  const signal = new AbortController().signal;
  try {
    turn.guide = {
      settings: 'Settings map',
      sources: 'Source switches',
      memory: 'Import paths',
      tasks: 'Task controls',
      connections: 'Account controls'
    };
    const catalog = await localCatalog(turn);
    assert.ok(catalog);
    assert.ok(catalog.spec.tools.find((t) => t.name === 'uuli_help')?.deferLoading);
    assert.ok(!JSON.stringify(catalog.spec).includes('Settings map'));
    const result = await catalog.call('uuli_help', { topic: 'settings' }, signal);
    assert.match(JSON.stringify(result.content), /Settings map/);
    assert.doesNotMatch(JSON.stringify(result.content), /Source switches|Account controls/);
    assert.equal((await catalog.call('uuli_help', { topic: 'question' }, signal)).isError, true);
    closeTurn(turn);
    assert.equal((await catalog.call('uuli_help', { topic: 'settings' }, signal)).isError, true);
  } finally {
    closeTurn(turn);
  }
});
