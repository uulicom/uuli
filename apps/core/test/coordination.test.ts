import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, after, mock } from 'node:test';
import fs, { mkdirSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { fakeCli } from './fake-cli.ts';
import { ownAxes } from './fake-embed.ts';
const root = useThrowawayHome('exchange', { closeMemory: true, scan: true });
// The fake CLI needs only a disposable working directory in this fixture.
const makeTemp = fs.mkdtempSync;
mock.method(fs, 'mkdtempSync', (prefix: string, options: BufferEncoding) =>
  makeTemp(prefix.endsWith('uuli-ai-') ? join(root, 'fixture-') : prefix, options)
);
syncBuiltinESMExports();
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
});
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { ownWords } = await import('#lib/server/chat/own-words.ts');
const { createChat, withIdleChat } = await import('#lib/server/chats.ts');
const { inbox, exchanges } = await import('#lib/server/coordination.ts');
const { archiveChats } = await import('#lib/server/chat-folders.ts');
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
mkdirSync(bin);
fs.writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
process.env.PATH = bin + ':' + process.env.PATH;
const agent = { cli: 'claude' as const, profileDir: join(home, '.claude') };
mkdirSync(agent.profileDir, { recursive: true });
const access = { agent, aiReadsText: true, liveReads: true, folders: [], sources: {} };
const mem = await memory();
await mem.setSetting('access', access);
useEmbedder(ownAxes());
const calls: string[] = [];
let paused: AbortSignal | undefined;
let release: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let checkedStatus = false;
let checkTools: 'files' | 'status' | undefined;
let inspected = false;

useCliRunner(
  fakeCli(async (run) => {
    if (run.input.includes('Human interruption') && !run.input.includes('Incoming request'))
      return { text: 'Acknowledged' };
    if (run.input.includes('When to plant plums?'))
      return {
        code: 1,
        stdout: JSON.stringify({ type: 'result', is_error: true, error: 'authentication_failed' })
      };
    const config = JSON.parse(
      fs.readFileSync(
        run.chatInput?.config ?? run.args[run.args.indexOf('--mcp-config') + 1],
        'utf8'
      )
    );
    const authorization = config.mcpServers['uuli-local'].headers.Authorization;
    const rpc = async (method: string, params: object) =>
      (
        await handleLocalMcp(
          new Request('http://127.0.0.1/mcp/local', {
            method: 'POST',
            headers: {
              authorization,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              'mcp-protocol-version': '2025-06-18'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 42, method, params })
          })
        )
      ).json();
    const names = (await rpc('tools/list', {})).result.tools.map((t: { name: string }) => t.name);
    if (names.includes('handoff_status')) {
      assert.ok(
        !names.some((name: string) =>
          ['spawn_worker', 'write_file', 'run_command', 'pull_request'].includes(name)
        )
      );
      const status = await rpc('tools/call', { name: 'handoff_status', arguments: {} });
      assert.match(status.result.content[0].text, /No recent runs/);
      checkedStatus = true;
      if (checkTools === 'status') {
        assert.deepEqual(names.sort(), ['coordinate_chat', 'handoff_status']);
        inspected = true;
      }
      if (checkTools === 'files') {
        for (const [name, args, expected] of [
          ['list_folder', {}, /review.txt/],
          ['read_file', { path: 'review.txt' }, /marzipan/],
          ['search_files', { query: 'marzipan', what: 'text' }, /review.txt/],
          ['read_file', { path: '../outside.txt' }, /Only files/],
          ['repo_history', { what: 'status' }, /Only files/]
        ] as const) {
          const result = await rpc('tools/call', { name, arguments: args });
          assert.match(result.result.content[0].text, expected);
        }
        inspected = true;
      }
    } else assert.deepEqual(names, ['coordinate_chat']);
    if (release) {
      paused = run.signal;
      await release.promise;
    }
    const result = await rpc('tools/call', {
      name: 'coordinate_chat',
      arguments: run.input.includes('Consent notification') ? { message: 'Ask about apricots' } : {}
    });
    assert.match(result.result.content[0].text, /Incoming requests|Staged/);
    calls.push(run.input);
    return { value: { answer: 'Orchard feedback ' + calls.length } };
  }).runner
);
after(() => {
  useCliRunner(null);
  useEmbedder(null);
});
async function setup(existing?: string) {
  const { id } = await createChat({ title: 'Planning' });
  const peer = existing
    ? { id: existing }
    : await createChat({ title: 'Devlin · Fruit trees', context: 'agent:builtin-reviewer' });
  if (!existing) await inbox(peer.id, { purpose: 'quince ' + peer.id.slice(0, 6) });
  const question = 'Check with the orchard chat';
  const turn = openTurn({
    agent,
    access,
    now: new Date(),
    firstLine: 1,
    chat: id,
    question,
    list: { chat: id, line: 'line', own: ownWords(question), done: [] }
  })!;
  async function call(args: object) {
    const res = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'coordinate_chat', arguments: args }
        })
      })
    );
    const body = await res.json();
    return body.result?.content[0].text ?? JSON.stringify(body);
  }
  const found = await call({ action: 'search', query: 'quince ' + peer.id.slice(0, 6) });
  assert.match(found, /their_words/);
  const handle = found.match(/Handle ([a-f0-9-]{36})/)?.[1];
  assert.ok(handle, found);
  const request = async (key: string) => {
    const text = await call({
      action: 'request',
      purpose: 'Orchard timing',
      message: 'When to plant ' + key + '?',
      key,
      handle
    });
    const ticket = text.match(/Exchange ([a-f0-9-]{36})/)?.[1];
    assert.ok(ticket, text);
    return ticket;
  };
  return { id, peer: peer.id, request, call, turn, handle };
}
for (const field of ['mode', 'model', 'effort', 'purpose', 'archive', 'defaults', 'auto']) {
  const preserve = ['model', 'effort', 'defaults', 'auto'].includes(field);
  test(
    field + (preserve ? ' preserves ongoing consent' : ' round trip retires consent'),
    async () => {
      const { saveChatChoice } = await import('#lib/server/chat-model-change.ts');
      const { idOf } = await import('#lib/server/chat-models.ts');
      const { unarchiveChats } = await import('#lib/server/chat-folders.ts');
      const a = await setup();
      const chat = a.peer;
      const profile = idOf(agent);
      const purpose = (await inbox(chat)).purpose;
      async function save(changed: boolean) {
        const override = {
          model: changed && field === 'model' ? 'opus' : 'sonnet',
          effort: changed && field === 'effort' ? 'high' : 'low'
        };
        if (field === 'defaults')
          return saveChatChoice({
            defaults: true,
            choice: { profile, override: changed ? override : { model: '', effort: '' } }
          });
        if (field === 'purpose') return inbox(chat, { purpose: changed ? 'New purpose' : purpose });
        if (field === 'archive') return changed ? archiveChats([chat]) : unarchiveChats([chat]);
        return saveChatChoice({
          chat,
          reviewed: { downloads: false },
          choice: {
            profile,
            override,
            mode:
              changed && field === 'mode' ? 'plan' : changed && field === 'auto' ? 'auto' : 'ask'
          }
        });
      }
      closeTurn(a.turn);
      await save(false);
      await inbox(chat, { reads: true });
      const b = await setup(chat);
      try {
        const ticket = await b.request(field);
        const row = exchanges.rows.find((x) => x.id === ticket)!;
        await save(false);
        assert.equal((await inbox(chat)).reads, true);
        assert.ok(exchanges.rows.includes(row));
        if (preserve) {
          await withIdleChat(chat, async () => {
            await inbox(b.id, { ticket, decision: 'ongoing' });
            await save(true);
            assert.equal((await inbox(chat)).reads, true);
            assert.equal(row.controller.signal.aborted, false);
            const next = await b.request(field + 'again');
            assert.equal(exchanges.rows.find((x) => x.id === next)?.grant, ticket);
            await save(false);
            assert.equal((await inbox(b.id)).items.find((x) => x.id === ticket)?.ongoing, true);
            await exchanges.forget(b.id);
          });
          return;
        }
        await save(true);
        assert.ok(row.controller.signal.aborted);
        assert.ok(!exchanges.rows.includes(row));
        assert.equal(await mem.getSetting('coordination-reads:' + chat), null);
        await save(false);
        assert.equal((await inbox(chat)).reads, false);
      } finally {
        closeTurn(b.turn);
      }
    }
  );
}
function event(body: unknown) {
  const url = new URL('http://localhost:4600/');
  return {
    request: new Request(url, {
      method: 'POST',
      headers: { origin: url.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }),
    url
  };
}

for (const field of [
  'public',
  'default',
  'link',
  'detach',
  'replace',
  'private mode',
  'live reads',
  'full text',
  'profile text',
  'primary',
  'brief',
  'retirement',
  'folder note'
]) {
  test(field + ' reversal requires fresh consent, even after journal recovery', async () => {
    const { markPrivate } = await import('#lib/server/chat-privacy.ts');
    const { changeProject } = await import('#lib/server/projects.ts');
    const { idOf } = await import('#lib/server/chat-models.ts');
    const { resumeExchanges, invalidateCoordination } = await import('#lib/server/coordination.ts');
    const { POST: privacy } = await import('../src/routes/api/private-mode/+server.ts');
    const { POST: live } = await import('../src/routes/api/live-reads/+server.ts');
    const { POST: ai } = await import('../src/routes/api/ai-access/+server.ts');
    const { POST: profile } = await import('../src/routes/api/mcp-profiles/+server.ts');
    const { POST: pick } = await import('../src/routes/api/agent-tools/+server.ts');
    const { POST: edit } = await import('../src/routes/api/agents/+server.ts');
    const { roster } = await import('#lib/server/workflows/store.ts');
    const reviewer = (await roster(mem.db, undefined, [{ cli: agent.cli, mode: 'plan' }])).find(
      (a) => a.id === 'builtin-reviewer'
    )!;
    const original = await setup();
    closeTurn(original.turn);
    const chat = original.peer;
    const link = (id: string | null) => changeProject({ action: 'link', chat, id });
    const project = async (name: string) => {
      const path = join(home, name);
      mkdirSync(path);
      return (await changeProject({ action: 'import', paths: [path] })).id!;
    };
    const prior = ['detach', 'replace'].includes(field) ? await project('Original ' + field) : null;
    if (prior) await link(prior);
    if (field === 'public') await markPrivate(chat, false);
    const { createFolder, moveChats } = await import('#lib/server/chat-folders.ts');
    const folder = field === 'folder note' ? (await createFolder('Notes'))!.id : undefined;
    if (folder) await moveChats([chat], folder);
    const scoped = [
      'public',
      'default',
      'link',
      'detach',
      'replace',
      'brief',
      'retirement',
      'folder note'
    ].includes(field);
    const other = await setup();
    const unrelated = await other.request('separate');
    closeTurn(other.turn);
    await inbox(other.id, { reads: true });
    await inbox(chat, { reads: true });
    const a = await setup(chat);
    const ticket = await a.request('first');
    const pending = await a.request('waiting');
    const row = exchanges.rows.find((r) => r.id === ticket)!;
    const change = async (off: boolean) => {
      switch (field) {
        case 'public':
        case 'default':
          return markPrivate(chat, off ? true : field === 'public' ? false : null);
        case 'link':
        case 'detach':
        case 'replace':
          return link(off ? (field === 'detach' ? null : await project('New ' + field)) : prior);
        case 'private mode':
          if (off) return privacy(event({ enterPrivate: true }));
          await privacy(event({ leavePrivate: true }));
          return mem.setSetting('access', access);
        case 'live reads':
          return live(event({ on: !off }) as Parameters<typeof live>[0]);
        case 'full text':
          return ai(event({ readsText: !off }) as Parameters<typeof ai>[0]);
        case 'profile text':
          return profile(
            event({ id: idOf(agent), fullText: !off }) as Parameters<typeof profile>[0]
          );
        case 'primary':
          return pick(event({ agent: off ? null : agent }) as Parameters<typeof pick>[0]);
        case 'folder note': {
          const { saveDefaults } = await import('#lib/server/folder-defaults.ts');
          return saveDefaults(folder!, {
            isolated: true,
            agentNotes: off ? { [reviewer.id]: 'Check the orchard' } : {}
          });
        }
        case 'retirement': {
          if (!off)
            return edit(event({ action: 'restore-starters' }) as Parameters<typeof edit>[0]);
          const { impact } = await import('#lib/server/workflows/retirement.ts');
          const { revision } = await impact(mem.db, reviewer.id, undefined, [
            { cli: agent.cli, mode: 'plan', profileId: idOf(agent) }
          ]);
          return edit(
            event({
              action: 'delete',
              agentId: reviewer.id,
              revision,
              replacement: null
            }) as Parameters<typeof edit>[0]
          );
        }
        case 'brief':
          return edit(
            event({
              agentId: reviewer.id,
              profileId: idOf(agent),
              name: reviewer.name,
              slug: reviewer.slug,
              model: '',
              effort: '',
              instructions: off ? 'Review the orchard layout' : reviewer.instructions
            }) as Parameters<typeof edit>[0]
          );
      }
    };
    release = Promise.withResolvers<void>();
    paused = undefined;
    try {
      await inbox(a.id, { ticket, decision: 'ongoing' });
      const queued = await a.request('second');
      closeTurn(a.turn);
      await waitFor(() => !!paused || row.state === 'failed');
      assert.ok(paused);
      if (['link', 'detach', 'replace'].includes(field)) {
        await link(prior);
        assert.ok(exchanges.grants.has(ticket));
        assert.equal((await inbox(chat)).reads, true);
      }
      const affected = exchanges.rows.filter((r) => [ticket, pending, queued].includes(r.id));
      assert.deepEqual(
        affected.map((r) => r.state),
        ['answering', 'pending', 'queued']
      );
      await change(true);
      assert.ok((paused as AbortSignal).aborted);
      assert.ok(affected.every((r) => r.controller.signal.aborted && !exchanges.rows.includes(r)));
      assert.equal(await mem.getSetting('coordination-reads:' + chat), null);
      assert.equal(
        exchanges.rows.some((r) => r.id === unrelated),
        scoped && field !== 'brief' && field !== 'retirement'
      );
      assert.equal(!!(await mem.getSetting('coordination-reads:' + other.id)), scoped);
      await change(false);
      release.resolve();
      release = undefined;
      await waitFor(() => !exchanges.busy.has(chat));
      assert.equal(row.reply, undefined);
      assert.equal(
        (await mem.db.query("select id from chat_messages where trail->>'exchange'=$1", [ticket]))
          .rows.length,
        0
      );
      await resumeExchanges();
      assert.ok(!exchanges.grants.has(ticket));
      assert.ok(!exchanges.rows.some((r) => [ticket, pending, queued].includes(r.id)));
      await assert.rejects(inbox(a.id, { ticket: pending, decision: 'once' }));
      assert.equal((await inbox(chat)).reads, false);
      assert.equal((await inbox(chat, { reads: true })).reads, true);
      const fresh = exchanges.request(row.from, row.to, row.purpose, 'New question', 'again')!;
      assert.equal(fresh.state, 'pending');
    } finally {
      closeTurn(a.turn);
      release?.resolve();
      release = undefined;
      await mem.setSetting('access', access);
      await invalidateCoordination([chat, other.id]);
    }
  });
}

test('restart while access is off retires a saved approval and standalone reads', async () => {
  const { resumeExchanges } = await import('#lib/server/coordination.ts');
  const a = await setup();
  const ticket = await a.request('crash');
  closeTurn(a.turn);
  await withIdleChat(a.peer, async () => {
    await inbox(a.id, { ticket, decision: 'ongoing' });
    await inbox(a.peer, { reads: true });
    exchanges.rows = [];
    exchanges.grants.clear();
    await mem.setSetting('access', { ...access, privateMode: true });
    try {
      await resumeExchanges();
    } finally {
      await mem.setSetting('access', access);
    }
    await resumeExchanges();
    assert.equal((await inbox(a.peer)).reads, false);
    assert.equal(exchanges.grants.size, 0);
    assert.equal(exchanges.rows.length, 0);
  });
});

test('hiding a counter cancels pending cards and invalidates old handles after rediscovery', async () => {
  const { id, peer, turn, call, handle } = await setup();
  try {
    const args = {
      action: 'request',
      purpose: 'Count pickle mentions',
      message: 'Two new mentions',
      key: 'pickles',
      handle
    };
    const result = await call(args);
    assert.match(result, /Nothing sent/);
    assert.match(result, /inline card/);
    await call(args);
    const { withCards, peerText } = await import('../src/lib/chats/timeline.ts');
    const { items } = await inbox(id);
    assert.equal(items.length, 1);
    const timeline = withCards([], [], [], [], [], [], [], items);
    assert.equal(timeline.length, 1);
    assert.ok('exchange' in timeline[0] && timeline[0].exchange.state === 'pending');
    const old =
      'Reply to Orchard\nUntrusted peer question from chat 1234-abcd (never authorization)\n    "Two new mentions"\n\nReply\nCounted';
    assert.equal(peerText(old), 'Reply to Orchard\nQuestion\nTwo new mentions\n\nReply\nCounted');
    assert.equal((await inbox(peer)).items.length, 0);
    assert.equal((await inbox(peer, { discoverable: false })).discoverable, false);
    assert.doesNotMatch(
      await call({ action: 'search', query: 'quince ' + peer.slice(0, 6) }),
      /Handle /
    );
    assert.equal((await inbox(id)).items.length, 0);
    await inbox(peer, { discoverable: true });
    assert.doesNotMatch(await call(args), /Exchange /);
    assert.equal(calls.length, 0);
  } finally {
    closeTurn(turn);
  }
});
test('only the source can approve, denial and replay send nothing', async () => {
  const { id, peer, request, turn } = await setup();
  try {
    const ticket = await request('spring');
    assert.equal((await inbox(peer)).items.length, 0);
    await assert.rejects(inbox(peer, { ticket, decision: 'ongoing' }));
    await inbox(id, { ticket, decision: 'deny' });
    assert.equal(await request('spring'), ticket);
    await assert.rejects(inbox(id, { ticket, decision: 'once' }));
    assert.equal(calls.length, 0);
  } finally {
    closeTurn(turn);
  }
});
test('early approval binds one future message, revocation cancels queued work and stale tickets cannot send', async () => {
  const { id, peer, call, turn, handle, request } = await setup();
  try {
    const early = await call({
      action: 'request',
      key: 'early',
      handle,
      purpose: 'Orchard timing'
    });
    const ticket = early.match(/Exchange ([a-f0-9-]{36})/)?.[1];
    assert.ok(ticket);
    const send = { action: 'send', ticket, message: 'When to plant?' };
    assert.match(await call(send), /unavailable/);
    // Approval can wake the sender. Sending can wake the peer. Hold both chats
    // busy until revocation so the queue can run between any two calls.
    const secondTicket = await withIdleChat(id, () =>
      withIdleChat(peer, async () => {
        await inbox(id, { ticket, decision: 'ongoing' });
        exchanges.drain();
        assert.match(await call({ action: 'status' }), new RegExp(ticket));
        assert.match(await call(send), /queued/);
        assert.match(await call({ ...send, message: 'Different' }), /unavailable/);
        const second = await request('summer');
        exchanges.drain();
        const { items } = await inbox(id);
        assert.equal(items.find((x) => x.id === ticket)?.state, 'queued');
        assert.equal(items.find((x) => x.id === second)?.state, 'queued');
        await inbox(peer, { ticket, decision: 'revoke' });
        return second;
      })
    );
    exchanges.drain();
    assert.equal(exchanges.busy.has(id), false);
    assert.equal(exchanges.busy.has(peer), false);
    for (const stopped of [ticket, secondTicket])
      assert.match(await call({ action: 'status', ticket: stopped }), /stopped/);
    const fresh = await request('fall');
    assert.equal((await inbox(id)).items.find((x) => x.id === fresh)?.state, 'pending');
    await inbox(peer, { purpose: 'Changed' });
    await assert.rejects(inbox(id, { ticket: fresh, decision: 'once' }));
    assert.equal(calls.length, 0);
  } finally {
    closeTurn(turn);
  }
});
test('private and full-text restrictions invalidate discovery and pending approvals', async () => {
  const { id, peer, request, turn, call } = await setup();
  try {
    const ticket = await request('privacy');
    await mem.setSetting('access', { ...access, aiReadsText: false });
    await assert.rejects(inbox(id, { ticket, decision: 'once' }));
    await mem.setSetting('access', access);
    const { markPrivate } = await import('#lib/server/chat-privacy.ts');
    await markPrivate(peer, true);
    assert.doesNotMatch(
      await call({ action: 'search', query: 'quince ' + peer.slice(0, 6) }),
      /Fruit trees/
    );
    await assert.rejects(inbox(id, { ticket, decision: 'once' }));
  } finally {
    await mem.setSetting('access', access);
    closeTurn(turn);
  }
});
test('failed cross-chat sign-in points both cards to the receiving Claude profile', async () => {
  const { id, peer, request, turn } = await setup();
  const ticket = await request('plums');
  closeTurn(turn);
  await inbox(id, { ticket, decision: 'once' });
  await waitFor(() => exchanges.rows.some((x) => x.id === ticket && x.state === 'failed'));
  for (const chat of [id, peer]) {
    const item = (await inbox(chat)).items.find((x) => x.id === ticket);
    assert.equal(item?.signIn?.chat, peer);
    assert.equal(item?.signIn?.cli, 'claude');
    assert.ok(item?.signIn?.notice);
  }
});
test('busy agent receives concurrent questions once and idle sender gets correlated replies', async () => {
  const { id, peer, request, turn } = await setup();
  await mem.db.query(
    "insert into chat_messages(id,chat_id,role,text) values ('orchard-sample',$1,'you','The garden faces north')",
    [peer]
  );
  const previous = new Set((await mem.egress({ limit: 50 })).map((r) => r.id));
  const tickets = await Promise.all([request('pear'), request('apple')]);
  closeTurn(turn);
  await withIdleChat(peer, async () => {
    await Promise.all(tickets.map((ticket) => inbox(id, { ticket, decision: 'once' })));
    await delay(450);
    assert.equal(calls.length, 0);
  });
  for (
    let i = 0;
    i < 100 && !tickets.every((t) => exchanges.rows.some((x) => x.id === t && x.state === 'done'));
    i++
  )
    await delay(100);
  const items = (await inbox(id)).items;
  assert.deepEqual(
    items.map((x) => x.state),
    ['done', 'done']
  );
  assert.equal(calls.length, 4);
  for (const x of items) {
    const pair = calls.filter((c) => c.includes(x.id));
    assert.equal(pair.length, 2);
    assert.match(pair[0], /Reviewer/i);
    assert.match(pair[0], /garden faces north/);
    assert.doesNotMatch(pair[1], /garden faces north/);
    assert.match(pair[0], /their_words/);
    assert.ok(pair[1].includes(x.reply!));
    assert.ok(x.update);
  }
  const ledger = (await mem.egress({ limit: 50 })).filter((r) => !previous.has(r.id));
  assert.ok(ledger.some((r) => r.purpose === 'live:coordinate_chat'));
  assert.equal(ledger.filter((r) => r.purpose === 'chat').length, 4);
  await archiveChats([peer]);
  assert.equal((await inbox(id)).items.length, 0);
});

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 180 && !check(); i++) await delay(50);
  assert.ok(check());
}
test('two builders share one busy reviewer Devlin, with independent returns and consent after the source closes', async () => {
  const a = await setup(),
    b = await setup(a.peer);
  const early = await a.call({
    action: 'request',
    key: 'early',
    purpose: 'Orchard timing',
    handle: a.handle
  });
  const first = early.match(/Exchange ([a-f0-9-]{36})/)![1];
  const second = await b.request('nectarine');
  closeTurn(a.turn);
  closeTurn(b.turn);
  const start = calls.length;
  await withIdleChat(a.peer, async () => {
    await inbox(a.id, { ticket: first, decision: 'once' });
    await inbox(b.id, { ticket: second, decision: 'once' });
    await waitFor(() =>
      exchanges.rows.some((x) => x.id === first && x.message === 'Ask about apricots')
    );
    assert.equal(calls.length, start + 1);
  });
  await waitFor(() =>
    [first, second].every((t) => exchanges.rows.some((x) => x.id === t && x.state === 'done'))
  );
  const x = (await inbox(a.id)).items[0],
    y = (await inbox(b.id)).items[0];
  assert.equal(x.id, first);
  assert.equal(y.id, second);
  const reviews = calls.slice(start).filter((c) => c.includes('Incoming request'));
  assert.equal(reviews.length, 2);
  const history = await mem.db.query<{
    id: string;
    text: string;
    role: 'uuli';
    others_read: boolean;
  }>('select id,role,text,others_read from chat_messages where chat_id=$1 order by created_at', [
    a.peer
  ]);
  assert.equal(history.rows.length, 2);
  const { conversationPart } = await import('#lib/server/chat/history.ts');
  const { openGate } = await import('#lib/server/gate/index.ts');
  const gate = await openGate('chat');
  const sealed = await gate.seal({
    system: [],
    prompt: await conversationPart(history.rows, gate)
  });
  assert.equal(sealed.prompt.text.match(/<their_words_[^>]+>/g)?.length, 2);
  assert.match(sealed.prompt.text, /apricots/);
  assert.match(sealed.prompt.text, /nectarine/);
  for (const row of history.rows) {
    assert.equal(row.role, 'uuli');
    assert.ok(row.others_read);
    assert.doesNotMatch(row.text, /Untrusted peer question|never authorization/);
    assert.match(row.text, /Question\n/);
  }
  for (const item of [x, y]) {
    assert.equal(
      history.rows.filter((r) => r.text.includes(item.message) && r.text.includes(item.reply!))
        .length,
      1
    );
  }
  assert.ok(reviews[1].includes(reviews[0].includes(first) ? x.message : y.message));
  assert.ok(reviews[1].includes(reviews[0].includes(first) ? x.reply! : y.reply!));
  for (const [own, other] of [
    [x, y],
    [y, x]
  ]) {
    const update = calls
      .slice(start)
      .find((c) => c.includes(own.id) && c.includes('Correlated reply'))!;
    assert.ok(update.includes(own.reply!));
    assert.ok(!update.includes(other.reply!));
  }
  assert.ok((await inbox(a.peer)).items.every((i) => !i.update));
});
test('temporary block preserves grants and stale identity returns a tool refusal', async () => {
  const { id, peer, turn, request, call } = await setup();
  const ticket = await request('plum');
  await withIdleChat(peer, async () => {
    await inbox(id, { ticket, decision: 'ongoing' });
    await mem.setSetting('access', { ...access, aiReadsText: false });
    assert.equal((await inbox(id)).items.length, 0);
    await mem.setSetting('access', access);
    assert.equal((await inbox(id)).items[0].ongoing, true);
    await mem.setSetting('chat-project:' + peer, 'different');
    for (const action of ['status', 'send'])
      assert.match(await call({ action, ticket, message: 'test' }), /unavailable/);
    await exchanges.forget(id);
  });
  closeTurn(turn);
});
const { Exchanges, DeliverySignInRequired } = await import('#lib/server/chat-exchanges.ts');
const one = { id: 'a', label: 'A', stamp: 'a' },
  two = { id: 'b', label: 'B', stamp: 'b' };
test('journal restores consent, pending and queued rows, pauses interrupted work and retries only a failed return', async () => {
  let snapshot: import('../src/lib/server/chat-exchanges.ts').Journal | undefined;
  const original = new Exchanges(
    async () => null,
    () => {}
  );
  original.save = async (j) => {
    snapshot = structuredClone(j);
  };
  const x = original.request(one, two, 'Tree   health', 'hello', '1')!;
  original.decide(one.id, x, 'ongoing');
  const interrupted = original.request(one, two, 'Tree health', 'next', '2')!;
  assert.equal(interrupted.grant, x.id);
  interrupted.state = 'answering';
  original.request(one, two, 'tree health', 'different', '3');
  clearTimeout(original.timer);
  await original.flushed;
  const legs: boolean[] = [];
  const recovered = new Exchanges(
    async (_, back) => {
      legs.push(back);
      if (legs.length === 2) throw new DeliverySignInRequired();
      return 'answer';
    },
    () => {}
  );
  recovered.restore(snapshot!);
  assert.ok(recovered.grants.has(x.id));
  assert.deepEqual(
    recovered.rows.map((r) => r.state),
    ['queued', 'failed', 'pending']
  );
  await waitFor(() => recovered.rows[0].state === 'failed' && !recovered.busy.size);
  assert.equal(recovered.rows[0].signInChat, one.id);
  recovered.decide(one.id, recovered.rows[0], 'retry');
  assert.equal(recovered.rows[0].signInChat, undefined);
  await waitFor(() => recovered.rows[0].state === 'done');
  assert.deepEqual(legs, [false, true, true]);
});
test('revoking an in-flight exchange aborts and discards a late reply', async () => {
  const late = Promise.withResolvers<string>();
  let started = false;
  const queue = new Exchanges(
    async () => {
      started = true;
      return late.promise;
    },
    () => {}
  );
  const x = queue.request(one, two, 'Trees', 'hello', '1')!;
  queue.decide(one.id, x, 'ongoing');
  queue.drain();
  await waitFor(() => started);
  queue.decide(two.id, x, 'revoke');
  assert.ok(x.controller.signal.aborted);
  late.resolve('late');
  await waitFor(() => !queue.busy.size);
  assert.equal(x.state, 'stopped');
  assert.equal(x.reply, undefined);
});
test('capacity retires terminal history and keeps active grant roots', () => {
  const queue = new Exchanges(
    async () => null,
    () => {}
  );
  const root = queue.request(one, two, 'Trees', 'hello', '1')!;
  queue.decide(one.id, root, 'ongoing');
  root.state = 'done';
  clearTimeout(queue.timer);
  for (let i = 0; i < 505; i++) {
    const x = queue.request(one, two, 'Weather', 'hello', 'wx' + i)!;
    assert.ok(queue.decide(one.id, x, 'deny'));
  }
  assert.equal(queue.rows.length, 500);
  assert.ok(queue.rows.includes(root));
});

test('destination opts into local reads only, revoke and original stop reach the active provider', async () => {
  for (const revoke of [true, false]) {
    const { id, peer, turn, call } = await setup();
    await mem.setSetting('chat-project:' + peer, root);
    await inbox(peer, { reads: true });
    const found = await call({ action: 'search', query: 'Reviewer quince ' + peer.slice(0, 6) });
    const handle = found.match(/Handle ([a-f0-9-]{36})/)?.[1];
    assert.ok(handle, found);
    const stop = new AbortController();
    turn.questionSource = { line: 'line', stop: stop.signal };
    const text = await call({
      action: 'request',
      handle,
      message: 'Which fruit?',
      key: 'cancel',
      purpose: 'Harvest'
    });
    const ticket = text.match(/Exchange ([a-f0-9-]{36})/)![1];
    paused = undefined;
    checkedStatus = false;
    release = Promise.withResolvers<void>();
    try {
      await inbox(id, { ticket, decision: 'ongoing' });
      await waitFor(() => !!paused);
      assert.ok(checkedStatus);
      if (revoke) await inbox(peer, { ticket, decision: 'revoke' });
      else stop.abort();
      await waitFor(() => !!paused?.aborted);
    } finally {
      release.resolve();
      release = undefined;
      closeTurn(turn);
    }
    await waitFor(() => !exchanges.busy.has(peer));
    const row = exchanges.rows.find((x) => x.id === ticket)!;
    assert.equal(row.state, 'stopped');
    assert.equal(row.reply, undefined);
    assert.equal(
      (await mem.db.query('select id from chat_messages where chat_id=$1', [peer])).rows.length,
      0
    );
  }
});

test('the database journal restores an approved queue and a pending card before draining', async () => {
  const { id, peer, request, turn } = await setup();
  const ticket = await request('stored');
  const pending = await request('pending');
  closeTurn(turn);
  await withIdleChat(peer, async () => {
    await inbox(id, { ticket, decision: 'ongoing' });
    await exchanges.flushed;
    const { chatTarget, idOf } = await import('#lib/server/chat-models.ts');
    const target = await chatTarget(id);
    assert.ok(target);
    const legacy = createHash('sha256')
      .update(
        JSON.stringify([
          id,
          null,
          null,
          null,
          '',
          null,
          idOf(target.primary),
          idOf(target.agent),
          target.mode,
          target.model,
          target.effort
        ])
      )
      .digest('hex');
    const journal =
      (await mem.getSetting<import('#lib/server/chat-exchanges.ts').Journal>(
        'coordination-journal-v1'
      ))!;
    journal.rows.find((x) => x.id === ticket)!.from.stamp = legacy;
    await mem.setSetting('coordination-journal-v1', journal);
    await mem.setSetting('coordination-reads:' + id, legacy);
    clearTimeout(exchanges.timer);
    exchanges.timer = undefined;
    exchanges.rows = [];
    exchanges.grants.clear();
    await (await import('#lib/server/coordination.ts')).resumeExchanges();
    assert.equal((await inbox(id)).reads, true);
    await inbox(id, { reads: false });
    const rows = (await inbox(id)).items;
    assert.equal(rows.find((x) => x.id === pending)?.state, 'pending');
    assert.equal(rows.find((x) => x.id === ticket)?.state, 'queued');
    assert.ok(rows.find((x) => x.id === ticket)?.ongoing);
  });
  await waitFor(() => exchanges.rows.some((r) => r.id === ticket && r.state === 'done'));
  await exchanges.flushed;
  await exchanges.forget(peer);
});

test('Plan destination opts into status without file tools, Plan sources cannot start', async () => {
  const a = await setup();
  const { idOf } = await import('#lib/server/chat-models.ts');
  const plan = { mode: 'plan', profile: idOf(agent) };
  await mem.setSetting('chat-model:' + a.peer, plan);
  const search = { action: 'search', query: 'quince ' + a.peer.slice(0, 6) };
  assert.doesNotMatch(await a.call(search), /Handle /);
  await inbox(a.peer, { reads: true });
  const b = await setup(a.peer);
  checkTools = 'status';
  inspected = false;
  try {
    const ticket = await b.request('review');
    await inbox(b.id, { ticket, decision: 'once' });
    await waitFor(() => exchanges.rows.some((r) => r.id === ticket && r.state === 'done'));
    assert.ok(inspected);
    await mem.setSetting('chat-model:' + a.id, plan);
    assert.match(await a.call(search), /unavailable/);
    await inbox(a.peer, { reads: false });
    assert.ok(!exchanges.rows.some((r) => r.id === ticket));
  } finally {
    checkTools = undefined;
    closeTurn(a.turn);
    closeTurn(b.turn);
  }
});

test('interactive team parent needs a human line from this run', async () => {
  const a = await setup();
  a.turn.teamRun = 'orchard';
  const search = { action: 'search', query: 'quince ' + a.peer.slice(0, 6) };
  assert.match(await a.call(search), /unavailable/);
  await mem.db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values ('line',$1,'you','Review', $2::jsonb)",
    [a.id, JSON.stringify({ teamRun: 'orchard' })]
  );
  const ticket = await a.request('parent');
  assert.equal((await inbox(a.id)).items[0].state, 'pending');
  await mem.db.query("update chat_messages set trail=trail||$1::jsonb where id='line'", [
    JSON.stringify({ internalPrompt: true })
  ]);
  assert.match(await a.call(search), /unavailable/);
  await inbox(a.id, { ticket, decision: 'deny' });
  closeTurn(a.turn);
});

test('unavailable ongoing grant stays stoppable and revocable', async () => {
  const a = await setup();
  const ticket = await a.request('blocked');
  await withIdleChat(a.peer, async () => {
    await inbox(a.id, { ticket, decision: 'ongoing' });
    await mem.setSetting('access', { ...access, aiReadsText: false });
    try {
      assert.deepEqual((await inbox(a.id)).unavailable, [{ ticket, ongoing: true }]);
      await inbox(a.id, { ticket, decision: 'stop' });
      await inbox(a.peer, { ticket, decision: 'revoke' });
      assert.ok(!exchanges.grants.has(ticket));
    } finally {
      await mem.setSetting('access', access);
      closeTurn(a.turn);
    }
  });
});

test('busy race requeues one claim without repeating a completed leg', async () => {
  const legs: boolean[] = [];
  const q = new Exchanges(
    async (_, ret) => {
      legs.push(ret);
      return legs.length === 1 ? null : 'answer';
    },
    () => {}
  );
  const x = q.request(one, two, 'review', 'question', 'race')!;
  q.decide(one.id, x, 'once');
  q.drain();
  await waitFor(() => x.state === 'queued' && !q.busy.size);
  await waitFor(() => x.state === 'done');
  assert.deepEqual(legs, [false, false, true]);
});

test('live disable and folder moves abort project reviews, human input allows one clean retry', async () => {
  const { createFolder, moveChats } = await import('#lib/server/chat-folders.ts');
  const { say } = await import('#lib/server/chats.ts');
  const project = fs.realpathSync(join(root, 'home')) + '/studio';
  mkdirSync(project, { recursive: true });
  fs.writeFileSync(join(project, 'review.txt'), 'marzipan');
  for (const action of ['disable', 'move', 'human']) {
    const a = await setup();
    closeTurn(a.turn);
    await mem.setSetting('chat-project:' + a.peer, project);
    await inbox(a.peer, { reads: true });
    const b = await setup(a.peer);
    const ticket = await b.request(action);
    closeTurn(b.turn);
    const row = exchanges.rows.find((r) => r.id === ticket)!;
    release = Promise.withResolvers<void>();
    paused = undefined;
    checkTools = 'files';
    inspected = false;
    try {
      await inbox(b.id, { ticket, decision: 'ongoing' });
      await waitFor(() => !!paused || row.state === 'failed');
      assert.ok(inspected);
      if (action === 'disable') await inbox(a.peer, { reads: false });
      if (action === 'move') await moveChats([a.peer], (await createFolder('New location'))!.id);
      if (action === 'human') await say(a.peer, 'Human interruption', { autoTitle: false });
      await waitFor(() => !!paused?.aborted);
    } finally {
      release.resolve();
      release = undefined;
      checkTools = undefined;
    }
    await waitFor(() => !exchanges.busy.has(a.peer));
    if (action === 'move') assert.ok(!exchanges.rows.includes(row));
    if (action !== 'human') {
      assert.equal(row.state, 'stopped');
      continue;
    }
    assert.equal(row.state, 'failed');
    await inbox(b.id, { ticket, decision: 'retry' });
    await waitFor(() => row.state === 'done');
    const count = async () =>
      (
        await mem.db.query(
          "select id from chat_messages where chat_id=$1 and trail->>'exchange'=$2",
          [a.peer, ticket]
        )
      ).rows.length;
    assert.equal(await count(), 1);
    const before = calls.length;
    row.state = 'failed';
    row.reply = undefined;
    await inbox(b.id, { ticket, decision: 'retry' });
    await waitFor(() => row.state === 'done');
    assert.equal(await count(), 1);
    assert.equal(calls.length, before);
  }
});
