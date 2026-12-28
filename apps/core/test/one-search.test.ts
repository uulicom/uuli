import { mcpToken } from './mcp-fixture.ts';
// One search for a chat's search_memory and ⌘K (docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md):
// words, word starts and meaning together, over passages, Memory's nodes and the list. A question
// asked in other words than the page used still finds it, first, before the rest of what recall
// gives. Vectors are chosen by hand, so meaning is decided here. Every page, person and word is made up.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { AGENT_CONTEXT } from '../src/lib/agent-context.ts';
import { writeFileSync } from 'node:fs';
import { itemId } from '@uuli/funnel';
import { after, before, describe, test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

const fixture = useThrowawayHome('one-search', { scan: true, closeMemory: true });
await (await (await import('@uuli/memory')).memory()).mergeSetting('access', { aiReadsText: true });

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { searchMemory } = await import('../src/lib/server/live/known.ts');
const { quickFind } = await import('../src/lib/server/quick-find.ts');
const { searchWords, wordsNeeded, wordsRank } = await import('../src/lib/server/kept-search.ts');

/** A unit vector along axis `i`, leaning a little toward the next one. */
const axis = (i: number, lean = 0): number[] => {
  const v = new Array<number>(384).fill(0);
  v[i] = 1;
  if (lean) v[i + 1] = lean;
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};
const near = (i: number) => async () => axis(i, 0.15);
const far = async () => axis(300);
const NOW = new Date('2026-12-06T12:00:00Z');

before(async () => {
  const mem = await memory();
  await mem.upsertPassages([
    {
      id: 'page-clay:0',
      source: 'browser',
      kind: 'page',
      item: 'page-clay',
      title: 'Stoneware clay bodies for functional mugs',
      text: 'Stoneware clay bodies for functional mugs (glazeweb)',
      at: '2026-11-19T10:00:00Z',
      embedding: axis(10)
    },
    {
      id: 'doc-kiln:0',
      source: 'files',
      kind: 'doc',
      item: 'doc-kiln',
      title: 'Kiln log.md',
      text: 'Cone 6 glaze test tiles: the celadon crawled, the tenmoku was fine.',
      at: '2026-11-21T10:00:00Z',
      embedding: axis(20)
    },
    {
      id: 'msg-order:0',
      source: 'messages',
      kind: 'message',
      item: 'messages:order',
      title: 'Messages, with Ines Varga',
      text: 'Your order of 25 kg arrives on Tuesday morning',
      who: 'Ines Varga',
      from_me: false,
      at: '2026-11-24T08:00:00Z',
      embedding: axis(30)
    },
    {
      id: 'page-bread:0',
      source: 'browser',
      kind: 'page',
      item: 'page-bread',
      title: 'Proving times for sourdough',
      text: 'Proving times for sourdough (crumbnotes)',
      at: '2026-11-25T10:00:00Z',
      embedding: axis(40)
    }
  ]);
});

describe('the words a search looks for', () => {
  test('the little words of a question are left out, a number is kept', () => {
    assert.deepEqual(searchWords('which clay was that page about for 25 mugs'), [
      'clay',
      '25',
      'mugs'
    ]);
  });

  test('with three words or more, most of them is enough, and more is ranked higher', () => {
    assert.equal(wordsNeeded(2, true), 2);
    assert.equal(wordsNeeded(4, true), 2);
    assert.equal(wordsNeeded(4, false), 4);
    assert.ok(wordsRank(3, 4) > wordsRank(2, 4));
  });
});

describe("a chat's search_memory", () => {
  test('a changed file gives its current path in place of the obsolete amount', async () => {
    const key = '~/Ledger.txt';
    const mem = await memory();
    const item = itemId({ source: 'files', kind: 'doc', key });
    await mem.upsertNodes([
      { id: 'file-ledger', type: 'item', source: 'files', kind: 'file', key, label: 'Ledger.txt' }
    ]);
    await mem.upsertPassages([
      {
        id: 'ledger:0',
        item,
        source: 'files',
        kind: 'doc',
        title: 'Ledger.txt',
        text: 'Clay reserve was 4200.',
        at: NOW.toISOString()
      }
    ]);
    writeFileSync(join(fixture, 'home', 'Ledger.txt'), 'Clay reserve is 4325.');
    const access = { sources: {}, folders: [] };
    const r = await searchMemory('clay reserve', await openGate('live:search_memory'), NOW, {
      vector: far,
      fileAccess: access
    });
    const hit = r.lines.find((l) => l.cite === 'passage:ledger:0')!;
    assert.match(hit.passage!.head!, /read_file: ~\/Ledger.txt/);
    assert.doesNotMatch(hit.passage!.passage, /4200/);
    const { readFile } = await import('../src/lib/server/live/files.ts');
    const current = await readFile(key, 1, 10, access);
    assert.match(current.lines[0].passage!.passage, /4325/);
  });

  test('late AI turns remain searchable with their provider and read_text opens the exact turn', async () => {
    const { keepScanPassages } = await import('../src/lib/server/passages/keep.ts');
    const { readWhole } = await import('../src/lib/server/live/known.ts');
    const { TURN_SEP } = await import('@uuli/funnel');
    const item = {
      source: 'agents' as const,
      kind: 'prompt',
      key: 'cursor:sample',
      weight: 1,
      label: 'Cursor session in ceramics',
      text: 'Session',
      body: [...Array(6).fill('early '.repeat(300)), 'Caraway glaze test'].join(TURN_SEP),
      at: NOW.toISOString()
    };
    try {
      await keepScanPassages([item], new Set(['agents']));
      const found = await searchMemory('Caraway', await openGate('live:search_memory'), NOW, {
        vector: far
      });
      const hit = found.lines.find((l) => l.cite === `passage:${itemId(item)}:6`);
      assert.match(hit?.passage?.head ?? '', /Cursor/);
      const read = await readWhole(hit!.cite, await openGate('live:read_text'));
      assert.deepEqual(
        read.lines.map((l) => l.passage?.passage),
        ['Caraway glaze test']
      );
    } finally {
      await keepScanPassages([], new Set(['agents']));
    }
  });

  test('a project name alone gets the relevant switch directions, including on empty results', async () => {
    const mem = await memory();
    const saved = await mem.getSetting('access');
    try {
      await mem.mergeSetting('access', {
        deep: { aiPrompts: true, aiTurns: false, searches: false }
      });
      const r = await searchMemory('quuxstone', await openGate('live:search_memory'), NOW, {
        vector: far
      });
      assert.match(r.notes.join(' '), /Everything you type to your AI/);
      assert.match(r.notes.join(' '), /Searches and pages/);
      assert.doesNotMatch(r.notes.join(' '), /What you ask your AI/);
      await mem.mergeSetting('access', { aiReadsText: false });
      const gate = await openGate('live:search_memory');
      const off = await searchMemory('stoneware', gate, NOW);
      assert.deepEqual(off.lines, []);
      const sent = (await gate.seal({ system: [], prompt: ['canary', ...off.notes] })).prompt.text;
      assert.match(sent, /Let my AI read the full text/);
      assert.doesNotMatch(sent, /canary|stoneware/i);
    } finally {
      await mem.setSetting('access', saved);
    }
  });

  test('a question in other words finds the page by its meaning, first', async () => {
    const gate = await openGate('live:search_memory');
    const r = await searchMemory('the site on what to throw cups from', gate, NOW, {
      vector: near(10)
    });
    assert.equal(r.lines[0].cite, 'passage:page-clay:0');
    assert.equal(r.lines.length, 1, 'unrelated context does not follow the match');
    assert.ok(!r.lines.some((l) => l.cite === 'passage:page-bread:0'));
  });

  test('most of the words is enough when the meaning is far', async () => {
    const gate = await openGate('live:search_memory');
    const r = await searchMemory('glaze tiles that crawled in the kiln last month', gate, NOW, {
      vector: far
    });
    assert.equal(r.lines[0].cite, 'passage:doc-kiln:0');
  });

  test("someone else's message found by meaning comes fenced as theirs", async () => {
    const gate = await openGate('live:search_memory');
    const r = await searchMemory('when does the pottery supplier deliver', gate, NOW, {
      vector: near(30)
    });
    const hit = r.lines.find((l) => l.cite === 'passage:msg-order:0');
    assert.ok(hit, r.lines.map((l) => l.cite).join('\n'));
    assert.equal(hit.passage?.mine, false);
  });

  test('⌘K finds the same page for the same words', async () => {
    const k = await quickFind('stoneware mugs', { vector: far });
    const pages = k.groups.flatMap((g) => g.hits).map((h) => h.id);
    assert.ok(pages.includes('page-clay:0'), pages.join(', '));
    const gate = await openGate('live:search_memory');
    const r = await searchMemory('stoneware mugs', gate, NOW, { vector: far });
    assert.equal(r.lines[0].cite, 'passage:page-clay:0');
  });
});

test('a connected client discovers context tools and opens the same prefix hits as chat', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { handleMcp } = await import('../src/lib/server/mcp.ts');
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'file:sample-manifest',
      source: 'files',
      type: 'item',
      kind: 'file',
      label: 'K73P_manifest.txt'
    }
  ]);
  await mem.upsertPassages([
    {
      id: 'sample-manifest:0',
      source: 'files',
      kind: 'doc',
      item: 'files:sample-manifest',
      title: 'Packing note',
      text: 'Velmora assigned the cobalt crate.'
    }
  ]);
  const client = new Client({ name: 'connected-agent', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
    requestInit: { headers: { authorization: 'Bearer ' + (await mcpToken()) } },
    fetch: (url, init) => handleMcp(new Request(url, init))
  });
  try {
    await client.connect(transport);
    assert.ok(client.getInstructions()?.includes(AGENT_CONTEXT));
    const { tools } = await client.listTools();
    for (const name of ['search_thoughts', 'read_text', 'who_am_i']) {
      assert.equal(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, true);
    }
    assert.notEqual(
      tools.find((t) => t.name === 'capture_thought')?.annotations?.readOnlyHint,
      true
    );
    for (const [query, id] of [
      ['K73', 'file:sample-manifest'],
      ['vel', 'passage:sample-manifest:0']
    ]) {
      const [external, chat] = await Promise.all([
        client.callTool({ name: 'search_thoughts', arguments: { query, limit: 1 } }),
        searchMemory(query, await openGate('live:search_memory'), new Date())
      ]);
      assert.ok(
        chat.lines.some((l) => l.cite.includes(id)),
        query
      );
      assert.ok(JSON.stringify(external.content).includes(id), query);
    }
    const source = await client.callTool({
      name: 'read_text',
      arguments: { id: 'passage:sample-manifest:0' }
    });
    assert.match(JSON.stringify(source.content), /cobalt crate/);
    await mem.upsertPassages([
      {
        id: 'sample-private:0',
        item: 'messages:sample-private',
        kind: 'message',
        source: 'messages',
        who: 'Fenn',
        from_me: false,
        text: 'Quorlan keeps the vermilion crate.'
      }
    ]);
    const savedAccess = await mem.getSetting<import('@uuli/contract').AccessChoice>('access');
    try {
      await mem.mergeSetting('access', { agent: { cli: 'claude' }, aiReadsText: false });
      for (const [name, args] of [
        ['search_thoughts', { query: 'quo' }],
        ['read_text', { id: 'passage:sample-private:0' }]
      ] as const) {
        const closed = await client.callTool({ name, arguments: args });
        assert.doesNotMatch(JSON.stringify(closed.content), /vermilion crate/);
      }
    } finally {
      await mem.setSetting('access', savedAccess);
    }
  } finally {
    await client.close();
  }
});

test('explicit search reuses its exact candidates for the second passage lookup', async (t) => {
  const mem = await memory();
  const repeated = t.mock.method(mem, 'searchPassages');
  const { searchContext } = await import('../src/lib/server/recall/search.ts');
  const reply = await searchContext(
    'the site on what to throw cups from',
    await openGate('chat'),
    NOW,
    { vector: near(10) }
  );
  assert.equal(reply.items[0]?.cite, 'passage:page-clay:0');
  assert.equal(repeated.mock.callCount(), 0);
});

test('a second reading finds permitted evidence without relaxing short searches', async (t) => {
  const { setEmbedder, embedderName } = await import('@uuli/models');
  const { memoryMatches } = await import('../src/lib/server/kept-search.ts');
  const previous = embedderName();
  setEmbedder('multilingual-e5-small');
  const mem = await memory();
  const read = mem.db.query.bind(mem.db);
  // A tiny fixture has no sample. Supply just its center and exercise both real distance queries.
  t.mock.method(mem.db, 'query', (sql: string, params: unknown[]) =>
    sql.includes('tablesample system')
      ? Promise.resolve({ rows: [{ center: JSON.stringify(axis(305)) }] })
      : read(sql, params)
  );
  useEmbedder(async (texts) => texts.map(() => axis(10)));
  const terms = ['bisque', 'vessels', 'shaping', 'supplies'];
  const lookup = (words: string[], allow: boolean) =>
    memoryMatches(mem, words, axis(300), 0.6, () => allow, undefined, 28);
  try {
    const id = 'page-clay:0';
    assert.ok((await lookup(terms, true)).passages.some((p) => p.id === id));
    assert.equal((await lookup(terms, false)).passages.length, 0);
    assert.ok(!(await lookup(terms.slice(0, 2), true)).passages.some((p) => p.id === id));
    useEmbedder(async () => {
      throw Error('Unavailable');
    });
    assert.ok(!(await lookup(terms, true)).passages.some((p) => p.id === id));
  } finally {
    useEmbedder(ownAxes());
    setEmbedder(previous);
  }
});

test('without the optional reranker explicit search keeps its exact results', async (t) => {
  const { hasReranker } = await import('@uuli/models');
  if (hasReranker()) {
    t.skip('local reranker is provisioned');
    return;
  }
  const { searchContext } = await import('../src/lib/server/recall/search.ts');
  const options = { vector: near(10) };
  const query = 'where is the page about throwing cups?';
  const normal = await searchContext(query, await openGate('chat'), NOW, options);
  const failed = await searchContext(query, await openGate('chat'), NOW, {
    ...options,
    retrieval: 'deep'
  });
  assert.equal(normal.route, 'original');
  assert.equal(failed.route, 'unavailable');
  assert.ok(normal.items.length);
  assert.deepEqual(
    failed.items.map((r) => r.cite),
    normal.items.map((r) => r.cite)
  );
});
