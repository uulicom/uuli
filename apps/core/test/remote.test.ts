import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import type { Action, Peer, Progress } from '@uuli/remote-protocol';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('phone', { scan: true, tmp: true });
const { memory } = await import('@uuli/memory');
const { memorySecrets, useSecretStore } = await import('@uuli/platform');
const { keychain } = await import('#lib/server/remote/storage.ts');
const { desktopBridge, attachmentRequest, phonePictures } =
  await import('#lib/server/remote/bridge.ts');
const { phoneLedger } = await import('#lib/server/remote/ledger.ts');
const { developmentRelay, lifetime, relayLifetime, phoneSettings } =
  await import('#lib/server/remote/lifetime.ts');
const { createChat, getChat } = await import('#lib/server/chats.ts');
const { listEvents } = await import('#lib/server/watch/list-events.ts');
const { markPrivate } = await import('#lib/server/chat-privacy.ts');
const { openPermitCall, askLocal, closePermitCall, permitAsks } =
  await import('#lib/server/ai/permits.ts');
const { POST: privacy } = await import('../src/routes/api/private-mode/+server.ts');
const { POST: configure, GET } = await import('../src/routes/api/remote/+server.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { ownAxes } = await import('./fake-embed.ts');

const peer: Peer = {
  deviceId: crypto.randomUUID(),
  label: 'Pocket',
  identityPubKey: 'fixture',
  dhPubKey: 'fixture'
};
const noWake = async () => {};
const base = { sources: {}, folders: [], privateMode: false };
const request = (body: unknown) => ({
  request: new Request('http://localhost/api/remote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
});

test('credentials are profile-specific and replacing a multi-part key fails closed', async (t) => {
  const original = memorySecrets();
  let fail = false;
  useSecretStore({
    ...original,
    save(id, value) {
      assert.ok(value.length <= 3000);
      if (fail && id.account.endsWith('.1')) return Promise.resolve(false);
      return original.save(id, value);
    }
  });
  t.after(() => useSecretStore(null));
  const profile = crypto.randomUUID();
  const keys = keychain('state', profile);
  const first = 'long invented secret 🐦'.repeat(600);
  await keys.save(first);
  assert.equal(await keys.load(), first);
  assert.equal(await keychain('tls', profile).load(), null);
  assert.equal(await keychain('state', crypto.randomUUID()).load(), null);
  fail = true;
  await assert.rejects(keys.save(first + 'second'));
  assert.equal(await keys.load(), first);
  fail = false;
  await Promise.all([keys.save('third'), keys.save('fourth')]);
  assert.equal(await keys.load(), 'fourth');
});

test('no transfer precedes its row or runs after privacy changes', async () => {
  const mem = await memory();
  await mem.setSetting('access', base);
  const send = phoneLedger(() => true);
  for (const [operation, purpose] of [
    ['account', 'remote-account'],
    ['session', 'remote-session'],
    ['push', 'remote-push'],
    ['blob', 'remote-blob']
  ] as const) {
    await send(operation, 64, 'relay', async () => {
      const [entry] = await mem.egress({ limit: 1 });
      assert.equal(entry.purpose, purpose);
      assert.equal(entry.to, operation === 'account' ? 'auth.uuli.com' : 'relay.uuli.com');
      assert.equal(entry.ok, null);
    });
  }
  const value = await send('frame', 75, 'direct', async () => {
    const [entry] = await mem.egress({ limit: 1 });
    assert.equal(entry.purpose, 'remote-frame');
    assert.equal(entry.to, 'phone-direct');
    assert.equal(entry.bytes, 75);
    assert.equal(entry.ok, null);
    return 'fictional answer';
  });
  assert.equal(value, 'fictional answer');
  await assert.rejects(
    send('blob', 42, 'relay', async () => {
      throw Error('private name');
    })
  );
  const rows = await mem.egress({ limit: 2 });
  assert.deepEqual(
    rows.map((r) => r.ok),
    [false, true]
  );
  assert.doesNotMatch(JSON.stringify(rows), /fictional answer|private name/);
  await mem.db.query('alter table egress rename to missing_egress');
  let sent = false;
  try {
    await assert.rejects(
      send('push', 10, 'relay', async () => {
        sent = true;
      })
    );
  } finally {
    await mem.db.query('alter table missing_egress rename to egress');
  }
  await mem.setSetting('access', { ...base, privateMode: true });
  await assert.rejects(
    send('session', 0, 'relay', async () => {
      sent = true;
    })
  );
  assert.equal(sent, false);
});

test('the window alone changes pairing and a private session closes immediately', async () => {
  const mem = await memory();
  await mem.setSetting('access', base);
  await mem.setSetting(phoneSettings, { mode: 'direct', offlineDrops: false });
  for (const profile of ['phone-link-staging', 'phone-link-relay'])
    await mem.setSetting(profile, { mode: 'relay', offlineDrops: true });
  const bridge = desktopBridge(() => true, noWake);
  let closed = false;
  lifetime.shutdown = () => {
    closed = true;
    bridge.close();
  };
  await assert.rejects(configure(request({ action: 'offer' })), { status: 403 });
  await assert.rejects(configure(request({ power: 'wake' })), { status: 403 });
  const state = await GET();
  assert.equal(state.headers.get('cache-control'), 'no-store');
  assert.equal((await state.json()).available, false);
  await privacy(request({ enterPrivate: true }));
  assert.ok(closed);
  const after = await (await GET()).json();
  assert.equal(after.mode, 'off');
  assert.equal(after.offlineDrops, false);
  for (const profile of ['phone-link-staging', 'phone-link-relay'])
    assert.deepEqual(await mem.getSetting(profile), { mode: 'off', offlineDrops: false });
  await assert.rejects(bridge.action({ type: 'chats.list' }, [], () => {}, peer));
  const next = desktopBridge(() => true, noWake);
  await assert.rejects(next.action({ type: 'chats.list' }, [], () => {}, peer));
  next.close();
  await privacy(request({ leavePrivate: true }));
  assert.equal((await (await GET()).json()).mode, 'off');
});

test('a phone sees one complete single-use permission, bound to its original chat', async (t) => {
  await (await memory()).setSetting('access', base);
  const chat = await createChat({ title: 'Paper flowers' });
  const other = await createChat({ title: 'Private sketch' });
  await markPrivate(other.id, true);
  const notices: string[] = [];
  const bridge = desktopBridge(
    () => true,
    async (_, kind) => {
      notices.push(kind);
    }
  );
  const ask = (action: Action) => bridge.action(action, [], () => {}, peer);
  t.after(() => bridge.close());
  const chats = await ask({ type: 'chats.list' });
  assert.deepEqual(chats.chats, [{ chatId: chat.id, title: chat.title }]);
  await assert.rejects(ask({ type: 'chats.read', chatId: other.id }));
  await assert.rejects(ask({ type: 'cancel_turn', chatId: chat.id }));
  const call = openPermitCall(
    { scope: 'chat:' + chat.id, chat: chat.id, where: 'A chat' },
    [],
    true
  );
  t.after(() => closePermitCall(call));
  const decision = askLocal(
    call,
    { title: 'Run one check?', detail: 'In the selected folder.', nativeCommand: true },
    { command: 'npm run check' },
    new AbortController().signal
  );
  const cards = await ask({ type: 'permits.list' });
  const item = cards.permits![0];
  assert.match(item.detail, /npm run check/);
  assert.ok(!JSON.stringify(cards).includes(permitAsks()[0].code));
  const approval: Action = {
    type: 'permits.decide',
    decision: 'allow',
    approvalId: item.approvalId,
    chatId: chat.id
  };
  await assert.rejects(ask({ ...approval, chatId: other.id }));
  await assert.rejects(ask({ ...approval, approvalId: 'a'.repeat(43) }));
  await assert.rejects(ask({ ...approval, decision: 'yes' } as unknown as Action));
  assert.equal(permitAsks().length, 1);
  assert.deepEqual(await ask(approval), { permits: [] });
  assert.equal(await decision, true);
  await assert.rejects(ask(approval));
  assert.deepEqual(notices, ['approval']);
  const setup = askLocal(
    call,
    { title: 'Enable edits?', detail: 'Change your settings', setting: 'liveWrites' },
    {},
    new AbortController().signal
  );
  assert.deepEqual(await ask({ type: 'permits.list' }), { permits: [] });
  closePermitCall(call);
  assert.equal(await setup, null);
});

test(
  'a phone turn wakes the desktop at acceptance and completion without sending drafts',
  { timeout: 20000 },
  async (t) => {
    const models = await import('@uuli/models');
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    const fake = fakeCli(() => ({ text: 'The doors open at seven.' }));
    useCliRunner(fake.runner);
    models.useEmbedder(ownAxes());
    models.useReactor(async () => null);
    const done = Promise.withResolvers<void>();
    const bridge = desktopBridge(() => true, noWake);
    t.after(() => {
      bridge.close();
      useCliRunner(null);
      models.useEmbedder(null);
      models.useReactor(null);
    });
    const mem = await memory();
    const access = { ...base, aiReadsText: true, agent: { cli: 'claude' } };
    await mem.setSetting('access', access);
    const seen: Progress[] = [];
    const abort = new AbortController();
    t.after(() => abort.abort());
    const events = listEvents(abort.signal).body!.getReader();
    await events.read();
    const wake = async () => {
      const next = new TextDecoder().decode((await events.read()).value);
      assert.equal(next, 'event: chat\ndata: refresh\n\n');
    };
    const png = PNG.sync.write(new PNG({ width: 32, height: 32 }));
    const { encode } = await import('jpeg-js');
    const jpeg = (width: number, height: number) =>
      encode({ width, height, data: Buffer.alloc(width * height * 4, 255) }).data;
    const file = {
      filename: '../../private-flyer.jpg',
      mimeType: 'image/jpeg',
      bytes: jpeg(32, 32)
    };
    const [picture] = await phonePictures([file]);
    assert.equal(picture.mimeType, 'image/png');
    assert.equal(PNG.sync.read(Buffer.from(picture.bytes)).width, 32);
    await assert.rejects(phonePictures([{ ...file, bytes: png }]));
    await assert.rejects(phonePictures([{ ...file, bytes: Buffer.of(255, 216, 0) }]));
    await assert.rejects(phonePictures([{ ...file, bytes: jpeg(2049, 16) }]));
    const progress = (p: Progress) => {
      seen.push(p);
      if (p.done) done.resolve();
    };
    const result = await bridge.action(
      { type: 'chats.send', text: 'Read my flyer.' },
      [file],
      progress,
      peer
    );
    assert.ok(result.chatId && result.queued);
    await wake();
    await done.promise;
    await wake();
    assert.ok(seen.length <= 2);
    assert.equal(seen.filter((p) => p.done).length, 1);
    assert.ok(seen.every((p) => !p.text && !p.step && (p.done || p.stopLine)));
    const reply = await bridge.action(
      { type: 'chats.read', chatId: result.chatId },
      [],
      progress,
      peer
    );
    assert.deepEqual(
      reply.messages?.map((m) => m.role),
      ['user', 'assistant']
    );
    assert.match(reply.messages![1].text, /doors open at seven/);
    assert.equal(reply.queued, false);
    assert.doesNotMatch(JSON.stringify([reply, seen, fake.runs]), /private-flyer/);
    assert.throws(() =>
      attachmentRequest('Review', [{ ...file, mimeType: 'application/octet-stream' }])
    );
    await mem.setSetting('access', { ...access, aiReadsText: false });
    await assert.rejects(
      bridge.action(
        { type: 'chats.send', text: 'Try again', chatId: result.chatId },
        [file],
        progress,
        peer
      )
    );
    assert.equal((await getChat(result.chatId))!.messages.length, 2);
  }
);

test('phone diagnostics reject labels, payloads and identifiers in storage and exports', async () => {
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const { record, withHistory } = await import('#lib/server/diagnostics.ts');
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const dir = join(root, 'phone-events');
  const db = openHistory(dir);
  const secret = 'canary-device@example.invalid';
  withHistory(db, () => {
    record('phone.action', { operation: 'pair', outcome: 'ok' });
    // @ts-expect-error no free text on this event
    record('phone.action', { operation: 'pair', outcome: 'ok', label: secret });
    // @ts-expect-error a remote failure cannot name the peer
    record('phone.action', { operation: 'request', outcome: secret });
  });
  assert.equal(db.read(0).length, 1);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /phone.action/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});

test('a flyer can add exactly the Calendar event shown, with current switches and a matching waiting card', async (t) => {
  const { calendarDb } = await import('./calendar-db.ts');
  const { newChange, changeOf } = await import('#lib/server/live/calendar.ts');
  const mem = await memory();
  const access = { ...base, sources: { calendar: true }, liveReads: true, liveCalendar: true };
  await mem.setSetting('access', access);
  const models = await import('@uuli/models');
  models.useEmbedder(ownAxes());
  const notices: string[] = [];
  const bridge = desktopBridge(
    () => true,
    async (_, kind) => {
      notices.push(kind);
    }
  );
  t.after(() => {
    bridge.close();
    models.useEmbedder(null);
  });
  const ask = (action: Action) => bridge.action(action, [], () => {}, peer);
  const chat = (await createChat({ title: 'Flyer' })).id;
  const line = crypto.randomUUID();
  await mem.db.query(
    "insert into chat_messages (id, chat_id, role, text) values ($1,$2,'you','Read my flyer')",
    [line, chat]
  );
  calendarDb(join(root, 'home'), [{ title: 'Breakfast', at: new Date(), calendar: 'Family' }]);
  const start = new Date(Date.now() + 3 * 86400000);
  start.setMilliseconds(0);
  const event = {
    title: 'Summer concert',
    notes: 'Meet by the oak',
    calendar: 'Family',
    start: start.toISOString(),
    end: new Date(+start + 3600000).toISOString(),
    allDay: false
  };
  const offer = async (notes: string) => {
    const proposed = await newChange(
      {
        now: false,
        chat,
        line,
        title: event.title,
        source: 'add_event',
        plan: { op: 'add', event: { ...event, notes } }
      },
      new Date()
    );
    assert.ok('change' in proposed, JSON.stringify(proposed));
    return proposed.change.id;
  };
  const id = await offer(event.notes);
  const item = (await ask({ type: 'permits.list' })).permits![0];
  assert.equal(item.chatId, chat);
  assert.match(item.detail, /Family.*Summer concert.*Starts: .*Ends: .*Meet by the oak/s);
  // The calendar watcher checks visibility independently of permits.list.
  await t.waitFor(() => assert.ok(notices.length), { interval: 5, timeout: 5000 });
  assert.deepEqual(notices, ['approval']);
  const action = {
    type: 'permits.decide',
    chatId: chat,
    approvalId: item.approvalId,
    decision: 'allow'
  } as const;
  await mem.setSetting('access', { ...access, liveCalendar: false });
  await assert.rejects(ask(action));
  assert.equal(changeOf(id)?.state, 'waiting');
  await mem.setSetting('access', access);
  await assert.rejects(ask({ ...action, approvalId: 'a'.repeat(43) }));
  const replies = await Promise.allSettled([ask(action), ask(action)]);
  assert.equal(replies.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(changeOf(id)?.state, 'done');
  assert.equal(changeOf(id)?.after?.title, event.title);
  await assert.rejects(ask(action));
  const next = await offer('Second night');
  const another = (await ask({ type: 'permits.list' })).permits![0];
  await ask({ ...action, approvalId: another.approvalId, decision: 'deny' });
  assert.equal(changeOf(next)?.state, 'declined');
  const oversized = await offer('x'.repeat(9000));
  assert.deepEqual(await ask({ type: 'permits.list' }), { permits: [] });
  const [review] = (await ask({ type: 'permits.list', watch: true })).permits!;
  assert.equal(review.review, 'desktop');
  assert.doesNotMatch(review.detail, /xxx/);
  await assert.rejects(ask({ ...action, approvalId: review.approvalId }));
  const { declineChange } = await import('#lib/server/live/calendar.ts');
  assert.equal(await declineChange(oversized), true);
});

test('dev sign-in is limited to paired loopback origins and isolated from staging', () => {
  const relay = (relayUrl: string, authUrl: string) =>
    developmentRelay({ UULI_RELAY_URL: relayUrl, UULI_AUTH_URL: authUrl });
  assert.equal(developmentRelay({}), undefined);
  assert.equal(relay('ws://127.0.0.1:8787', 'http://127.0.0.1:8787')?.profile, 'phone-link-local');
  assert.equal(
    relay('wss://relay-staging.uuli.com', 'https://auth-staging.uuli.com')?.profile,
    'phone-link-staging'
  );
  assert.throws(() => relay('wss://relay-staging.uuli.com', 'http://127.0.0.1:8787'));
  assert.throws(() => relay('ws://127.0.0.1:8787', 'http://127.0.0.1:8989'));
  assert.throws(() => relay('ws://somewhere.example', 'http://somewhere.example'));
});

test('single-agent handoffs retain their brief, and changed handoffs need a new review', async (t) => {
  const { destination } = await import('#lib/server/live/start-chats.ts');
  const { saveProposal, proposalReceipt } = await import('#lib/server/workflows/proposals.ts');
  const { showHandoff, removeHandoff } = await import('#lib/server/ai/permits.ts');
  const mem = await memory();
  await mem.setSetting('access', {
    ...base,
    aiReadsText: true,
    liveReads: true,
    agent: { cli: 'claude' }
  });
  const chatId = (await createChat({ title: 'Sketch' })).id;
  const source = crypto.randomUUID();
  await mem.db.query(
    "insert into chat_messages (id, chat_id, role, text) values ($1,$2,'you','Make a plan')",
    [source, chatId]
  );
  const where = await destination(chatId, source);
  assert.ok(where);
  const bridge = desktopBridge(() => true, noWake);
  const ask = (action: Action) => bridge.action(action, [], () => {}, peer);
  const provider = { cli: 'claude', profileId: 'hidden-profile' };
  const task = { title: 'Plan', brief: 'List the next steps.', mode: 'plan' as const, ...provider };
  const envelope = {
    version: 1,
    posture: 'plan' as const,
    approvedProviders: [provider],
    maxConcurrency: 2,
    allowLocalPreviews: false
  };
  const batch = {
    provider: 'Claude',
    tasks: [task],
    envelope,
    providers: [{ ...provider, label: 'Claude' }]
  };
  const id = await saveProposal(source, { parent: chatId, where, batch, agents: [] });
  t.after(() => {
    removeHandoff(id);
    bridge.close();
  });
  const first = (await ask({ type: 'permits.list' })).permits![0];
  assert.ok(first.detail.includes(task.brief));
  const decision = {
    type: 'permits.decide',
    chatId,
    decision: 'deny',
    approvalId: first.approvalId
  } as const;
  for (const copy of [
    { envelope: undefined },
    { previousEnvelope: envelope },
    { references: [{ marker: '[#Image 1]', sent: '2026-01-02T00:00:00Z', current: true }] },
    { envelope: { ...envelope, allowLocalPreviews: true } },
    {
      envelope: {
        ...envelope,
        posture: 'auto_worktree' as const,
        project: { path: '~/Code/Sketch', baseBranch: 'main' }
      }
    },
    { needsProject: true },
    { requiresCopy: true, base: 'local main', project: '~/Code/Sketch' }
  ]) {
    removeHandoff(id);
    showHandoff(id, chatId, { ...batch, ...copy });
    // Neither generation of the phone UI can approve a build as a plain chat.
    assert.deepEqual(await ask({ type: 'permits.list' }), { permits: [] });
    const [desktop] = (await ask({ type: 'permits.list', watch: true })).permits!;
    assert.equal(desktop.review, 'desktop');
    assert.ok(!desktop.detail.includes(task.brief));
    await assert.rejects(ask({ ...decision, decision: 'allow', approvalId: desktop.approvalId }));
    await assert.rejects(ask({ ...decision, decision: 'allow' }));
  }
  removeHandoff(id);
  showHandoff(id, chatId, { ...batch, tasks: [task, { ...task, title: 'Draft' }] });
  const [group] = (await ask({ type: 'permits.list', watch: true })).permits!;
  assert.equal(group.choices?.length, 1);
  assert.match(group.fields![1].value, /List the next steps/);
  assert.match(group.fields![1].name, /Draft/);
  assert.match(group.choices![0].label, /Plan mode/);
  assert.doesNotMatch(JSON.stringify([first, group]), /hidden-profile/);
  await assert.rejects(
    ask({ ...decision, approvalId: group.approvalId, decision: 'allow', choice: 1 })
  );
  assert.deepEqual(await ask({ type: 'permits.list' }), { permits: [] });
  await assert.rejects(ask(decision));
  removeHandoff(id);
  showHandoff(id, chatId, batch);
  await assert.rejects(ask({ ...decision, approvalId: group.approvalId }));
  await assert.rejects(ask(decision));
  const second = (await ask({ type: 'permits.list' })).permits![0];
  await ask({ ...decision, approvalId: second.approvalId });
  assert.match(await proposalReceipt(id), /cancelled/);
});

test('sleep invalidates outstanding work and wake leaves a disabled profile off', async () => {
  const { power } = await import('#lib/server/remote/service.ts');
  const mem = await memory();
  await mem.setSetting('access', base);
  await mem.setSetting(phoneSettings, { mode: 'off', offlineDrops: false });
  const before = lifetime.epoch;
  const relayBefore = relayLifetime.epoch;
  let stageStopped = 0;
  relayLifetime.shutdown = () => {
    stageStopped++;
  };
  let stopped = 0;
  lifetime.shutdown = () => {
    stopped++;
  };
  power('sleep');
  assert.equal(stopped, 1);
  assert.equal(lifetime.epoch, before + 1);
  assert.equal(relayLifetime.epoch, relayBefore + 1);
  assert.equal(stageStopped, 1);
  assert.ok(relayLifetime.sleeping);
  assert.equal((await (await GET()).json()).paused, true);
  power('wake');
  assert.equal(relayLifetime.sleeping, false);
  const status = await (await GET()).json();
  assert.equal(status.paused, false);
  assert.equal(status.mode, 'off');
  assert.equal(status.relayOnline, false);
  assert.equal(stopped, 1);
});
test('mobile capture, task editing, completion, reopening and day view use desktop records', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', base);
  const models = await import('@uuli/models');
  models.useEmbedder(ownAxes());
  const bridge = desktopBridge(() => true, noWake);
  t.after(() => {
    bridge.close();
    models.useEmbedder(null);
  });
  const send = (action: Action) => bridge.action(action, [], () => {}, peer);
  const text = 'Reserve a rehearsal room';
  assert.equal((await send({ type: 'capture', kind: 'task', text })).saved, 'created');
  assert.equal((await send({ type: 'capture', kind: 'task', text })).saved, 'existing');
  assert.equal(
    (await send({ type: 'capture', kind: 'note', text: 'Rehearsal is in the auditorium.' })).saved,
    'created'
  );
  const get = async () =>
    (await send({ type: 'tasks.board' })).board!.find((k) => k.title === text)!;
  const item = await get();
  assert.equal(item.group, 'today');
  const change = (c: import('@uuli/remote-protocol').TaskChange) =>
    send({ type: 'tasks.change', id: item.id, change: c });
  await change({ action: 'note', text: 'Ask about seating.' });
  assert.deepEqual((await send({ type: 'tasks.detail', id: item.id })).notes, [
    'Ask about seating.'
  ]);
  await change({ action: 'priority', priority: 1 });
  assert.equal((await get()).priority, 1);
  assert.ok((await send({ type: 'day.read' })).day?.attention.some((t) => t.id === item.id));
  await change({ action: 'due', date: '2099-04-07' });
  assert.equal((await get()).group, 'upcoming');
  await assert.rejects(change({ action: 'due', date: '2099-02-31' }));
  await change({ action: 'done' });
  assert.equal((await get()).group, 'completed');
  await change({ action: 'reopen' });
  assert.equal((await get()).group, 'upcoming');
  await assert.rejects(change({ action: 'forget' } as never));
  await mem.setSetting('access', { ...base, privateMode: true });
  await assert.rejects(send({ type: 'day.read' }));
  await assert.rejects(send({ type: 'capture', kind: 'note', text }));
  await mem.setSetting('access', base);
});

test(
  'mobile receives each public Codex update once before the saved answer',
  { timeout: 30000 },
  async (t) => {
    const { codexStream } = await import('./fake-cli.ts');
    const models = await import('@uuli/models');
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    const text = 'The show starts at seven.';
    const stream = codexStream({ text: JSON.stringify({ answer: text, sources: [] }) });
    const milestone = 'I found the play. I’m checking the start time.';
    stream.splice(1, 0, {
      type: 'item.completed',
      item: { id: 'post1', type: 'agent_message', phase: 'commentary', text: milestone }
    });
    const fake = fakeCli(() => ({ text, stream, pace: 115 }));
    useCliRunner(fake.runner);
    models.useEmbedder(ownAxes());
    models.useReactor(async () => null);
    const bridge = desktopBridge(() => true, noWake);
    const { mobileAlerts } = await import('#lib/server/remote/alerts.ts');
    const device = { ...peer, deviceId: crypto.randomUUID() };
    const pushed: string[] = [];
    const alerts = mobileAlerts(
      {
        peers: () => [device],
        send: async (_, kind, route, preview) => {
          assert.ok((await preview?.())?.body);
          assert.equal(kind, 'reply');
          pushed.push(route.handle);
        }
      },
      () => true,
      async (ids) => new Set(ids),
      async () => [],
      { decision: 5, reply: 20, workers: 90 }
    );
    await alerts.action(device, { type: 'alerts.set', mode: 'all' });
    t.after(() => alerts.close());
    t.after(() => {
      bridge.close();
      models.useEmbedder(null);
      models.useReactor(null);
      useCliRunner(null);
    });
    await (
      await memory()
    ).setSetting('access', { ...base, aiReadsText: true, agent: { cli: 'codex' } });
    const seen: Progress[] = [];
    const done = Promise.withResolvers<void>();
    const result = await bridge.action(
      { type: 'chats.send', text: 'What time is the school play?' },
      [],
      (p) => {
        seen.push(p);
        if (p.done) done.resolve();
      },
      peer
    );
    const queued = await bridge.action(
      { type: 'chats.send', chatId: result.chatId!, text: 'And when do doors open?' },
      [],
      (p) => {
        seen.push(p);
        if (p.done) done.resolve();
      },
      peer
    );
    assert.equal(queued.queueDepth, 1);
    await done.promise;
    await new Promise((r) => setTimeout(r, 130));
    assert.equal(pushed.length, 2);
    const tap = await alerts.action(device, { type: 'alerts.open', handle: pushed[1] });
    assert.equal(tap.chatId, result.chatId);
    assert.ok(tap.alertItem);
    assert.deepEqual(
      seen.flatMap((p) => p.updates ?? []),
      [milestone, milestone]
    );
    assert.equal(seen.at(-1)?.done, true);
    assert.equal(new Set(seen.map((s) => s.stopLine).filter(Boolean)).size, 2);
    const saved = await bridge.action(
      { type: 'chats.read', chatId: result.chatId! },
      [],
      () => {},
      peer
    );
    assert.deepEqual(
      saved.messages?.map((m) => m.role),
      ['user', 'assistant', 'user', 'assistant']
    );
    assert.deepEqual(
      saved.messages?.flatMap((m) => m.updates ?? []),
      [milestone, milestone]
    );
  }
);

test('alerts stay opt-in, quiet a burst, ignore stale cards and isolate taps by device', async (t) => {
  const { mobileAlerts } = await import('#lib/server/remote/alerts.ts');
  await (await memory()).setSetting('access', base);
  const chatId = (await createChat({ title: 'Stage supplies' })).id;
  const device = { ...peer, deviceId: crypto.randomUUID() };
  const sent: { handle: string; quiet: boolean; group: string }[] = [];
  const requests: import('@uuli/remote-protocol').Permit[] = [];
  const alerts = mobileAlerts(
    {
      peers: () => [device],
      send: async (id, kind, route) => {
        assert.equal(id, device.deviceId);
        assert.equal(kind, 'approval');
        sent.push(route);
      }
    },
    () => true,
    async (ids) => new Set(ids),
    async () => requests,
    { decision: 10, reply: 10, workers: 20 }
  );
  t.after(() => alerts.close());
  const add = () => {
    const approvalId = crypto.randomUUID();
    requests.push({ title: 'Hold for review', detail: 'Do not send me', chatId, approvalId });
    alerts.update(requests);
    return approvalId;
  };
  const pause = () => new Promise((r) => setTimeout(r, 75));
  add();
  await pause();
  assert.equal(sent.length, 0);
  await alerts.action(device, { type: 'alerts.set', mode: 'grouped' });
  const first = add();
  add();
  const seen = add();
  await alerts.action(device, { type: 'alerts.seen', item: seen });
  add();
  requests.pop();
  alerts.update(requests);
  await pause();
  assert.equal(sent.length, 2);
  assert.deepEqual(
    sent.map((x) => x.quiet),
    [false, true]
  );
  assert.equal(sent[0].group, sent[1].group);
  assert.ok(!JSON.stringify(sent).includes(chatId));
  const tap = { type: 'alerts.open', handle: sent[0].handle } as const;
  assert.deepEqual(await alerts.action(peer, tap), {});
  const selected = await alerts.action(device, tap);
  assert.equal(selected.chatId, chatId);
  assert.ok([first, requests[2].approvalId].includes(selected.alertItem!));
  requests.length = 0;
  alerts.update(requests);
  assert.deepEqual(await alerts.action(device, tap), {});
  add();
  await alerts.action(device, { type: 'alerts.set', mode: 'off' });
  await pause();
  assert.equal(sent.length, 2);
});

test('a remembered grant requires confirmation on the exact pending option', async (t) => {
  await (await memory()).setSetting('access', base);
  const chatId = (await createChat({ title: 'Sound check' })).id;
  const call = openPermitCall({ scope: 'chat:' + chatId, chat: chatId, where: 'A chat' }, [], true);
  const bridge = desktopBridge(() => true, noWake);
  t.after(() => {
    closePermitCall(call);
    bridge.close();
  });
  const ask = (action: Action) => bridge.action(action, [], () => {}, peer);
  let saved = 0;
  const result = askLocal(
    call,
    { title: 'Open public pages?', detail: 'This profile', pages: true },
    { Page: 'https://example.test' },
    new AbortController().signal,
    async (current, chatOnly) => {
      assert.equal(chatOnly, false);
      assert.ok(current());
      saved++;
      return true;
    }
  );
  const [item] = (await ask({ type: 'permits.list', watch: true })).permits!;
  assert.ok(item.choices?.[2].confirm);
  const action = {
    type: 'permits.decide',
    chatId,
    decision: 'allow',
    approvalId: item.approvalId,
    choice: 2
  } as const;
  await assert.rejects(ask(action));
  await assert.rejects(ask({ ...action, choice: 0, confirmed: true }));
  assert.equal(saved, 0);
  await ask({ ...action, confirmed: true });
  assert.equal(await result, true);
  await assert.rejects(ask({ ...action, confirmed: true }));
  assert.equal(saved, 1);
});

test('a phone answers the actual pending question once, with no provider handle', async (t) => {
  await (await memory()).setSetting('access', base);
  const chat = await createChat({ title: 'Set design' });
  const bridge = desktopBridge(() => true, noWake);
  const ask = (action: Action) => bridge.action(action, [], () => {}, peer);
  const { askQuestions } = await import('#lib/server/ai/permits.ts');
  const call = openPermitCall(
    {
      scope: 'chat:' + chat.id,
      chat: chat.id,
      where: 'A chat',
      cancelQuestion: () => assert.fail('unexpected cancellation')
    },
    [],
    true
  );
  t.after(() => {
    closePermitCall(call);
    bridge.close();
  });
  const reply = askQuestions(
    call,
    'Leo',
    [{ id: 'private-id', question: 'Which branch?', choices: [], multiple: false }],
    new AbortController().signal
  );
  const [question] = (await ask({ type: 'permits.list', watch: true })).permits!;
  assert.doesNotMatch(JSON.stringify(question), /private-id/);
  assert.equal(question.questions![0].question, 'Which branch?');
  const action = {
    type: 'permits.decide',
    chatId: chat.id,
    approvalId: question.approvalId,
    decision: 'allow',
    choice: 0
  } as const;
  await assert.rejects(ask(action));
  await assert.rejects(ask({ ...action, replies: [[]] }));
  const answer = { ...action, replies: [['cues']] };
  await ask(answer);
  assert.deepEqual(await reply, [['cues']]);
  await assert.rejects(ask(answer));
});

test('a worker can request approval while the phone reads its idle parent', async (t) => {
  await (await memory()).setSetting('access', base);
  const parent = await createChat({ title: 'Box office' });
  const child = await createChat({ title: 'Cue sheet', context: 'handoff:' + parent.id });
  const bridge = desktopBridge(() => true, noWake);
  t.after(() => bridge.close());
  const changes: Progress[] = [];
  const ask = (action: Action) => bridge.action(action, [], (p) => changes.push(p), peer);
  const waitForChanges = async (n: number) => {
    for (let i = 0; i < 100 && changes.length < n; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(changes.length, n);
    return changes.at(-1)!.permits!;
  };
  assert.equal((await ask({ type: 'chats.list' })).liveApprovals, true);
  assert.deepEqual((await ask({ type: 'permits.list', watch: true })).permits, []);
  await ask({ type: 'chats.read', chatId: parent.id });
  const call = openPermitCall(
    { scope: 'chat:' + child.id, chat: child.id, where: 'A chat' },
    [],
    true
  );
  t.after(() => closePermitCall(call));
  const check = () =>
    askLocal(
      call,
      {
        title: 'Commit these files locally?',
        detail: 'Includes all edits to these files. Nothing will be pushed.',
        commit: true
      },
      {
        Folder: 'Stage lighting',
        Branch: 'cues',
        Message: 'Add the cues',
        Reason: 'Confirm changes',
        Files: 'play.md\nlights.md'
      },
      new AbortController().signal
    );
  const waiting = check();
  const [item] = await waitForChanges(1);
  assert.equal(item.chatId, child.id);
  assert.equal(item.choices?.[0].label, 'Commit locally');
  assert.deepEqual(
    item.fields?.map((f) => f.name),
    ['Folder', 'Branch', 'Message', 'Reason', 'Files']
  );
  assert.equal(item.fields?.at(-1)?.value, 'play.md\nlights.md');
  assert.ok(!JSON.stringify(item).includes(permitAsks()[0].code));
  const decision = {
    choice: 0,
    type: 'permits.decide',
    chatId: child.id,
    approvalId: item.approvalId,
    decision: 'allow'
  } as const;
  await assert.rejects(ask({ ...decision, chatId: parent.id }));
  await assert.rejects(ask({ ...decision, choice: 1 }));
  await assert.rejects(ask({ ...decision, replies: [['yes']] }));
  const file = permitAsks()[0].fields.at(-1)!;
  file.value = 'different.md';
  await assert.rejects(ask(decision));
  file.value = 'play.md\nlights.md';
  // An unbound legacy card can still be dismissed, never granted.
  await assert.rejects(ask(decision));
  await ask({ ...decision, choice: undefined, decision: 'deny' });
  assert.equal(await waiting, false);
  assert.deepEqual(await waitForChanges(2), []);
  await assert.rejects(ask(decision));
  const setting = askLocal(
    call,
    { title: 'Commit these files locally?', detail: 'Sensitive example', commit: true },
    { note: 'Private field' },
    new AbortController().signal
  );
  const [notice] = await waitForChanges(3);
  assert.equal(notice.review, 'desktop');
  assert.doesNotMatch(JSON.stringify(notice), /Sensitive example|Private field/);
  assert.deepEqual((await ask({ type: 'permits.list' })).permits, []);
  await assert.rejects(ask({ ...decision, approvalId: notice.approvalId }));
  await assert.rejects(ask({ ...decision, approvalId: notice.approvalId, decision: 'deny' }));
  closePermitCall(call);
  assert.equal(await setting, null);
  assert.deepEqual(await waitForChanges(4), []);
  await markPrivate(child.id, true);
  const hidden = openPermitCall(
    { scope: 'chat:' + child.id, chat: child.id, where: 'A chat' },
    [],
    true
  );
  t.after(() => closePermitCall(hidden));
  const denied = askLocal(
    hidden,
    { title: 'Run a check?', detail: 'Hidden', nativeCommand: true },
    {},
    new AbortController().signal
  );
  assert.deepEqual((await ask({ type: 'permits.list', watch: true })).permits, []);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(changes.length, 4);
  closePermitCall(hidden);
  assert.equal(await denied, null);
});

test('phone groups handoffs only under visible parents and omits archived families', async (t) => {
  await (await memory()).setSetting('access', base);
  const { createFolder } = await import('#lib/server/chat-folders.ts');
  const root = (await createFolder('Arts'))!;
  const folder = (await createFolder('Rehearsals', root.id))!.id;
  const parent = await createChat({ title: 'Lighting', folder, context: 'agent:builtin-pm' });
  const child = await createChat({ title: 'Cue sheet', folder, context: 'handoff:' + parent.id });
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const list = () => bridge.action({ type: 'chats.list' }, [], () => {}, peer);
  const { chats, folders } = await list();
  assert.equal(folders?.find((f) => f.id === folder)?.parent, root.id);
  assert.equal(chats?.find((c) => c.chatId === parent.id)?.agent, 'builtin-pm');
  assert.deepEqual(
    chats?.find((c) => c.chatId === child.id),
    {
      chatId: child.id,
      title: child.title,
      folder,
      parentChatId: parent.id
    }
  );
  await markPrivate(parent.id, true);
  const hidden = await list();
  assert.ok(!JSON.stringify(hidden).includes(parent.id));
  assert.ok(!JSON.stringify(hidden).includes('Lighting'));
  await markPrivate(parent.id, false);
  await (await memory()).db.query('update chats set archived_at=now() where id=$1', [parent.id]);
  const archived = await list();
  assert.ok(!archived.chats?.some((c) => c.chatId === parent.id || c.chatId === child.id));
});

test('chat creation reaches other phones on both transports and never sends private rows', async (t) => {
  await (await memory()).setSetting('access', base);
  const direct = desktopBridge(() => true, noWake);
  const relay = desktopBridge(() => true, noWake);
  t.after(() => {
    direct.close();
    relay.close();
  });
  const phones = [direct, relay].map((bridge) => {
    const other = { ...peer, deviceId: crypto.randomUUID() };
    const events: Progress[] = [];
    return { bridge, other, events };
  });
  for (const { bridge, other, events } of phones)
    await bridge.action({ type: 'chats.list' }, [], (p) => events.push(p), other);
  const created = await direct.action({ type: 'chats.create', setup: {} }, [], () => {}, peer);
  assert.ok(created.chatId);
  const child = await createChat({ title: 'New worker', context: 'handoff:' + created.chatId });
  const hidden = await createChat({ title: 'Private idea' });
  await markPrivate(hidden.id, true);
  for (
    let i = 0;
    i < 150 &&
    phones.some((p) => !p.events.some((e) => e.chatList?.chats.some((c) => c.chatId === child.id)));
    i++
  )
    await new Promise((r) => setTimeout(r, 10));
  for (const { bridge, other, events } of phones) {
    const list = events.at(-1)?.chatList;
    assert.ok(list?.chats.some((c) => c.chatId === created.chatId));
    assert.equal(list?.chats.find((c) => c.chatId === child.id)?.parentChatId, created.chatId);
    assert.ok(!events.some((e) => e.chatList?.chats.some((c) => c.chatId === hidden.id)));
    bridge.unsubscribe(other.deviceId);
    events.length = 0;
  }
  await createChat({ title: 'After disconnect' });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(phones.every((p) => p.events.length === 0));
});

test('phone deletion requires the exact visible family and stops at the confirmed chat', async (t) => {
  await (await memory()).setSetting('access', base);
  const bridge = desktopBridge(() => true, noWake);
  t.after(() => bridge.close());
  const parent = await createChat({ title: 'Festival' });
  const child = await createChat({ title: 'Tickets', context: 'handoff:' + parent.id });
  const other = await createChat({ title: 'Unrelated' });
  const remove = (confirmedIds: string[]) =>
    bridge.action({ type: 'chats.delete', chatId: parent.id, confirmedIds }, [], () => {}, peer);
  const ids = [parent.id, child.id];
  await assert.rejects(remove([parent.id]));
  await assert.rejects(remove([...ids, other.id]));
  await markPrivate(child.id, true);
  await assert.rejects(remove(ids));
  assert.ok(await getChat(parent.id));
  assert.ok(await getChat(child.id));
  await markPrivate(child.id, false);
  const events: Progress[] = [];
  assert.ok(
    (await bridge.action({ type: 'chats.list' }, [], (p) => events.push(p), peer)).canDeleteChats
  );
  assert.deepEqual((await remove(ids)).deletedChatIds, ids);
  assert.ok(!(await getChat(parent.id)));
  assert.ok(!(await getChat(child.id)));
  assert.ok(await getChat(other.id));
  await assert.rejects(remove(ids));
  for (let i = 0; i < 150 && !events.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    events.some((e) => e.chatList && !e.chatList.chats.some((c) => ids.includes(c.chatId)))
  );
});

test('phone resumes only its visible list and thread, with legacy and lost-base fallback', async (t) => {
  const { revision, restore } = await import('@uuli/remote-protocol');
  const db = (await memory()).db;
  await (await memory()).setSetting('access', base);
  const bridge = desktopBridge(() => true, noWake);
  t.after(() => bridge.close());
  const events: Progress[] = [];
  const ask = (a: Action, who = peer) => bridge.action(a, [], (p) => events.push(p), who);
  const chat = await createChat({ title: 'Rehearsal notes' });
  for (let i = 0; i < 6; i++) await createChat({ title: 'Practice ' + i });
  const original = await ask({ type: 'chats.list' });
  assert.ok(original.incrementalChats && original.chats && original.folders);
  const known = { chats: revision(original.chats), folders: revision(original.folders) };
  const request: Action = { type: 'chats.list', known };
  bridge.unsubscribe(peer.deviceId);
  const reply = await ask(request);
  assert.deepEqual(reply.listDelta, {
    chats: { base: known.chats },
    folders: { base: known.folders }
  });
  assert.equal(reply.chats, undefined);
  assert.ok((await ask(request, { ...peer, deviceId: crypto.randomUUID() })).chats);
  const worker = await createChat({ title: 'New worker', context: 'handoff:' + chat.id });
  for (let i = 0; i < 100 && !events.some((e) => e.listDelta); i++)
    await new Promise((r) => setTimeout(r, 10));
  const delta = events.find((e) => e.listDelta)?.listDelta;
  assert.ok(delta);
  const updated = restore(original.chats, delta.chats)!;
  assert.ok(updated.some((row) => row.chatId === worker.id));
  assert.deepEqual((await ask(request)).chats, updated);
  const insert = (text: string) =>
    db.query("insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you',$3)", [
      crypto.randomUUID(),
      chat.id,
      text
    ]);
  await insert('Rehearsal details '.repeat(40));
  const read: Action = { type: 'chats.read', chatId: chat.id };
  const initial = (await ask(read)).messages!;
  await insert('Start at seven.');
  const result = await ask({ ...read, known: revision(initial) });
  assert.ok(result.messageDelta);
  assert.doesNotMatch(JSON.stringify(result), /Rehearsal details/);
  assert.deepEqual(restore(initial, result.messageDelta), (await ask(read)).messages);
  await markPrivate(chat.id, true);
  await assert.rejects(ask({ ...read, known: revision(initial) }));
  const visible = await ask({ type: 'chats.list', known: { ...known, chats: revision(updated) } });
  assert.ok(!JSON.stringify(visible).includes(chat.id));
  const remaining = visible.chats ?? restore(updated, visible.listDelta!.chats)!;
  assert.ok(!remaining.some((row) => row.chatId === chat.id || row.parentChatId === chat.id));
  bridge.forget(peer.deviceId);
  assert.ok(
    (await ask({ type: 'chats.list', known: { ...known, chats: revision(remaining) } })).chats
  );
});

test('desktop and phone keep named and drafted empty chats but omit untouched placeholders', async (t) => {
  await (await memory()).setSetting('access', base);
  const bridge = desktopBridge(() => true, noWake);
  t.after(() => bridge.close());
  const ask = (a: Action) => bridge.action(a, [], () => {}, peer);
  const { renameChat } = await import('#lib/server/chat-privacy.ts');
  const { listChats } = await import('#lib/server/chats.ts');
  const { hasStoredActivity } = await import('#lib/chats/activity.ts');
  const { POST } = await import('../src/routes/api/unfinished/+server.ts');
  const make = async () => (await createChat({ context: 'agent:builtin-pm' })).id;
  const [blank, named, typed, attached, mobile] = await Promise.all(
    Array.from({ length: 5 }, make)
  );
  const ids = [blank, named, typed, attached, mobile];
  async function check(expected: string[]) {
    const rows = (await listChats()).filter((row) => ids.includes(row.id));
    assert.deepEqual(
      rows
        .filter(hasStoredActivity)
        .map((row) => row.id)
        .sort(),
      [...expected].sort()
    );
    const phone = await ask({ type: 'chats.list' });
    assert.deepEqual(
      phone.chats
        ?.filter((row) => ids.includes(row.chatId))
        .map((row) => row.chatId)
        .sort(),
      [...expected].sort()
    );
  }
  await check([]);
  await renameChat(named, 'New chat');
  for (const [id, body] of [
    [typed, 'Unsent words'],
    [attached, null]
  ] as const) {
    await POST({
      request: new Request('http://localhost/api/unfinished', {
        method: 'POST',
        body: JSON.stringify({ slot: 'chat:' + id, body, hasAttachments: !body })
      })
    } as Parameters<typeof POST>[0]);
  }
  await check([named, typed, attached]);
  await ask({ type: 'chat.retain', chatId: mobile });
  await ask({ type: 'chat.retain', chatId: mobile });
  await check([named, typed, attached, mobile]);
  await markPrivate(blank, true);
  await assert.rejects(ask({ type: 'chat.retain', chatId: blank }));
});

test('Inbox tracks unread answers on Direct and Relay independently of wake windows and visibility', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', base);
  const { id: chat } = await createChat({ title: 'Fictional Glacier' });
  const line = crypto.randomUUID();
  await mem.db.query(
    "insert into chat_messages(id,chat_id,role,text,inbox_unread,created_at) values($1,$2,'uuli','Do not include these words',true,now()-interval '2 days')",
    [line, chat]
  );
  const other = { ...peer, deviceId: crypto.randomUUID() };
  const direct = desktopBridge(() => true, noWake);
  const relay = desktopBridge(
    () => true,
    noWake,
    { peers: () => [peer], send: async () => {} },
    'relay'
  );
  t.after(() => {
    direct.close();
    relay.close();
  });
  const updates: Progress[] = [];
  const ask = (a: Action) => direct.action(a, [], (p) => updates.push(p), other);
  const get = async () => (await ask({ type: 'alerts.inbox' })).inbox!;
  const control = (a: Action) => relay.action(a, [], () => {}, peer);
  await ask({ type: 'permits.list', watch: true });
  assert.equal((await ask({ type: 'chats.list' })).alerts, undefined);
  assert.equal((await ask({ type: 'chats.list' })).hasInbox, true);
  assert.ok((await get()).replies.some((r) => r.item === line));
  assert.doesNotMatch(JSON.stringify(await get()), /Glacier|Do not include/);
  await assert.rejects(ask({ type: 'alerts.set', mode: 'all' }));
  await assert.rejects(ask({ type: 'alerts.pause', paused: true }));
  await assert.rejects(control({ type: 'alerts.quiet', hours: { start: '25:00', end: '06:00' } }));
  await markPrivate(chat, true);
  assert.ok(!(await get()).replies.some((r) => r.item === line));
  await ask({ type: 'alerts.seen', item: line });
  await markPrivate(chat, false);
  assert.ok((await get()).replies.some((r) => r.item === line));
  assert.equal((await ask({ type: 'chats.read', chatId: chat })).messages?.at(-1)?.replyId, line);
  await control({ type: 'alerts.seen', item: line });
  await new Promise((r) => setTimeout(r, 220));
  assert.ok(updates.some((u) => u.inboxChanged));
  assert.ok(!(await get()).replies.some((r) => r.item === line));
});

test('scheduled wakes survive restart, expire independently and resolve only for the original live pairing', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', base);
  const { mobileAlerts } = await import('#lib/server/remote/alerts.ts');
  const { pairing, inbox, registerMode } = await import('#lib/server/remote/inbox.ts');
  const { id: chatId } = await createChat({ title: 'Stage schedule' });
  const device = { ...peer, deviceId: crypto.randomUUID() };
  const sent: { handle: string; ttl?: number }[] = [];
  const visible = async (ids: string[]) => new Set(ids);
  const current = crypto.randomUUID(),
    expired = crypto.randomUUID(),
    fresh = crypto.randomUUID(),
    old = crypto.randomUUID();
  let cards = [current, expired].map((approvalId) => ({
    chatId,
    approvalId,
    title: 'Review change',
    detail: 'Private review'
  }));
  const open = () =>
    mobileAlerts(
      {
        peers: () => [device],
        send: async (_id, _kind, route) => {
          sent.push(route);
        }
      },
      () => true,
      visible,
      async () => cards,
      { decision: 40, reply: 40, workers: 40 }
    );
  await registerMode(device, 'all', false);
  for (const [item, kind, minutes] of [
    [expired, 'approval', 6],
    [current, 'approval', 2],
    [fresh, 'reply', 12],
    [old, 'reply', 16]
  ] as const) {
    if (kind === 'reply')
      await mem.db.query(
        "insert into chat_messages(id,chat_id,role,text,inbox_unread) values($1,$2,'uuli','Private answer',true)",
        [item, chatId]
      );
    await mem.db.query(
      "insert into phone_alerts(device,pairing,item,chat_id,kind,queued_at) values($1,$2,$3,$4,$5,now()-$6::int*interval '1 minute')",
      [device.deviceId, pairing(device), item, chatId, kind, minutes]
    );
  }
  const first = open();
  await first.resume();
  for (let i = 0; i < 80 && sent.length < 2; i++) await new Promise((r) => setTimeout(r, 15));
  first.close();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((r) => r.ttl && r.ttl <= 180 && r.ttl > 150));
  const next = open();
  t.after(() => next.close());
  await next.resume();
  const taps = sent.map((r) => ({ type: 'alerts.open' as const, handle: r.handle }));
  const snapshot = () => inbox(device, [device], cards, visible);
  const opened = await Promise.all(taps.map((tap) => next.action(device, tap)));
  assert.deepEqual(new Set(opened.map((r) => r.alertItem)), new Set([current, fresh]));
  assert.deepEqual(await next.action({ ...device, identityPubKey: 'rotated' }, taps[0]), {});
  assert.equal((await snapshot()).handles.length, 2);
  assert.equal((await snapshot()).replies.find((r) => r.chatId === chatId)?.count, 2);
  cards = [];
  assert.equal((await snapshot()).retired.length, 1);
  await mem.db.query("update phone_alerts set sent_at=now()-interval '25 hours' where pairing=$1", [
    pairing(device)
  ]);
  for (const tap of taps) assert.deepEqual(await next.action(device, tap), {});
  assert.equal((await snapshot()).retired.length, 2);
  assert.equal((await snapshot()).replies.find((r) => r.chatId === chatId)?.count, 2);
  assert.equal(sent.length, 2);
  await mem.db.query('delete from chats where id=$1', [chatId]);
  assert.ok(!(await snapshot()).replies.some((r) => r.chatId === chatId));
  next.forget(device.deviceId);
  for (let i = 0; i < 40 && (await snapshot()).retired.length; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual((await snapshot()).retired, []);
});

test('alert controls respect desktop clocks, live run boundaries and one sound across paired phones', async () => {
  const mem = await memory();
  await mem.setSetting('access', base);
  const { alertDelivery, changeAlerts, desktopAlerts, quietNow, registerMode, runMuted } =
    await import('#lib/server/remote/inbox.ts');
  const at = (hour: number) => new Date(2026, 1, 1, hour);
  const overnight = { quiet: { start: '22:00', end: '08:00' }, pausedUntil: 0 };
  assert.ok(quietNow(overnight, at(22)) && quietNow(overnight, at(7)));
  assert.ok(!quietNow(overnight, at(8)) && !quietNow(overnight, at(21)));
  const second = { ...peer, deviceId: crypto.randomUUID() };
  const devices = [peer, second];
  await assert.rejects(
    desktopAlerts(devices, { type: 'mode', deviceId: second.deviceId, mode: 'grouped' })
  );
  for (const p of devices) await registerMode(p, 'grouped', false);
  await desktopAlerts(devices, { type: 'primary', deviceId: second.deviceId });
  assert.equal((await alertDelivery(peer, devices, 'reply'))?.quiet, true);
  assert.equal((await alertDelivery(second, devices, 'approval'))?.quiet, false);
  await changeAlerts({ type: 'alerts.pause', paused: true });
  assert.equal(await alertDelivery(second, devices, 'approval'), undefined);
  await changeAlerts({ type: 'alerts.pause', paused: false });
  const { id: parent } = await createChat({ title: 'Rehearsal' });
  const runId = crypto.randomUUID();
  const { id: child } = await createChat({ title: 'Sets' });
  const { id: other } = await createChat({ title: 'Lighting' });
  await mem.db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values($1,$2,'Dance','running','[]')",
    [runId, parent]
  );
  await mem.db.query(
    "insert into workflow_tasks(id,run_id,stage_id,child_chat_id,title,brief,target,workspace,status) values($1,$2,'one',$3,'Sets','','{}','{}','running')",
    [crypto.randomUUID(), runId, child]
  );
  const mute = { type: 'alerts.mute' as const, chatId: parent, runId, muted: true };
  await assert.rejects(changeAlerts({ ...mute, chatId: other }));
  await changeAlerts(mute);
  assert.ok(await runMuted(child));
  assert.ok(await runMuted(parent));
  assert.ok(!(await runMuted(other)));
  await changeAlerts({ ...mute, chatId: child, muted: false });
  assert.ok(!(await runMuted(parent)));
  await mem.db.query("update workflow_runs set status='completed' where id=$1", [runId]);
  await assert.rejects(changeAlerts(mute));
});
