// Interactive reads in an invented, busy home. No model or outside service is used.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { namesOff, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('interactive-reads', { scan: true, closeMemory: true });
const { memory, Memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { openNamer } = await import('../src/lib/server/gate/names.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { GET } = await import('../src/routes/api/cares/+server.ts');
const { refreshCares } = await import('../src/lib/server/cares/index.ts');
const { listCares } = await import('../src/lib/server/cares/store.ts');
useEmbedder(ownAxes());
after(() => useEmbedder(null));

test('Home reads saved questions and nudges without starting the 90-day scan', async (t) => {
  const mem = await memory();
  await mem.db.query(
    `insert into cares (id, area, statement, question, evidence, score, by, found, updated)
     values ('check', 'joys', 'Pottery', 'Keep pottery?', '[]', 70, 'rules', now(), now())`
  );
  const scan = t.mock.method(Memory.prototype, 'headSeq');
  const home = (key: string) =>
    GET({ url: new URL('http://localhost/api/cares?' + key) } as Parameters<typeof GET>[0]);
  const [asks, due] = await Promise.all([home('questions=1'), home('due=1')]);
  assert.equal((await asks.json()).questions[0].id, 'check');
  assert.deepEqual((await due.json()).due, []);
  assert.equal(scan.mock.callCount(), 0);
  await home('');
  assert.equal(scan.mock.callCount(), 1, 'the full page still refreshes the saved inferences');
});

test('reply evidence crosses pages, using the right source, dates, names and directions', async () => {
  const mem = await memory();
  const now = new Date();
  // The first of six replies straddles two pages. Group messages and malformed directions
  // would swamp the evidence if the metadata read coerced them to one-to-one replies.
  await mem.db.query(
    `insert into events (id, at, seen, source, kind, body)
     select 'sample:' || i, $1::timestamptz + (i - 2060) * interval '1 minute', $1,
       case when i > 2050 then 'messages-other' else 'messages.test' end, 'message',
       jsonb_build_object('conversation','thread', 'sender','River North',
         'group',i < 1024, 'fromMe',case when i between 1036 and 2050
           then to_jsonb((i % 2 = 1)::text) else to_jsonb(i % 2 = 1) end)
     from generate_series(1, 2060) i`,
    [now.toISOString()]
  );
  await mem.db.query(
    `insert into events (id, at, seen, source, kind, body)
     select 'old:' || i, $1::timestamptz - interval '91 days' + i * interval '1 minute', $1,
       'messages', 'message', jsonb_build_object('conversation','thread',
       'conversationName','River North', 'fromMe', i % 2 = 1)
     from generate_series(1, 10) i`,
    [now.toISOString()]
  );
  await refreshCares(now, true);
  const quick = (await listCares()).find((c) => c.id.startsWith('people:quick:'));
  assert.equal(quick?.who, 'River North');
  assert.match(quick.evidence[0], /answered 6 .*usually within a minute/);
});

test('the gate masks whole names as written, longest first, including punctuation and Unicode', async (t) => {
  await namesOff(t);
  const mem = await memory();
  const labels = ['Lyra Vale', 'Lyra Vale Finch', 'Νίκη Rae', "C++ D'Or", 'Quinn [Q]'];
  await mem.upsertNodes(
    labels.map((label, i) => ({
      id: 'e:name-' + i,
      type: 'entity' as const,
      label,
      facts: { kind: 'person' }
    }))
  );
  const gate = await openNamer('labels-everywhere');
  const [short, long, greek, plus, bracket] = labels.map(gate.name);
  assert.match(long, /^contact \d+$/);
  assert.equal(
    gate.rename("Lyra Vale Finch, Lyra Vale and Lyra. Νίκη Rae, C++ D'Or / Quinn [Q]!"),
    `${long}, ${short} and someone. ${greek}, ${plus} / ${bracket}!`
  );
  const untouched = "𐐀Lyra Vale / lyra vale / Νίκη Rae٣ / C++ D'Orz";
  const full = await openNamer('labels');
  assert.equal(full.rename(untouched), untouched);
  assert.equal(full.rename('Lyra Vale_Finch, Lyra Vale Finch'), `${short}_Finch, ${long}`);
  await gate.saved();
});

test('one entity read matches whole labels, aliases and handles across the follow-up', async (t) => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:studio',
      type: 'entity',
      label: 'Studio [A]',
      facts: { kind: 'org', aliases: ['ΑΟΣ'], handles: ['a+b@example.invalid'] }
    },
    { id: 'e:letter', type: 'entity', label: 'Kelvin', facts: { kind: 'org' } },
    {
      id: 'e:hidden',
      type: 'entity',
      label: 'Hidden Entry',
      hidden: true,
      facts: { kind: 'person' }
    }
  ]);
  const nodes = t.mock.method(Memory.prototype, 'entityNames');
  const ask = async (question: string, earlier: string[] = []) => {
    const r = await recall(
      { question, purpose: 'chat', budget: 12000 },
      { gate: await openGate('chat'), earlier }
    );
    return r.evidence.map((l) => l.cite).filter((c) => c.startsWith('thing:'));
  };
  assert.deepEqual(await ask('“studio [a]” and Hidden Entry', ['Kelvin']), [
    'thing:e:studio',
    'thing:e:letter'
  ]);
  assert.equal(nodes.mock.callCount(), 1);
  assert.deepEqual(await ask('αος'), ['thing:e:studio']);
  assert.deepEqual(await ask('“ſtudio [A]”'), ['thing:e:studio']);
  assert.deepEqual(await ask('a+b@EXAMPLE.invalid'), ['thing:e:studio']);
  assert.deepEqual(await ask('𐐀Studio [A], αος٣, aa+b@example.invalid'), []);
});

test('a cancelled search keeps completed vectors and a retry embeds only what is missing', async (t) => {
  const { claimVectors } = await import('../src/lib/server/truth/near.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into claims (id, subject, source, force, bound, text, said_at)
     select 'note:' || i, 'self', 'uuli.reveal', 'states', 'exact', 'Studio note ' || i, now()
     from generate_series(1, 300) i`
  );
  const claims = await mem.claims({ sources: ['uuli.reveal'] });
  const stop = new AbortController();
  const embed = ownAxes();
  const calls: string[][] = [];
  useEmbedder(async (texts) => {
    calls.push(texts);
    if (calls.length === 2) stop.abort();
    return embed(texts);
  });
  t.after(() => useEmbedder(ownAxes()));
  await assert.rejects(claimVectors(claims, stop.signal), { name: 'AbortError' });
  assert.equal(calls.length, 2);
  const saved = await mem.db.query<{ text: string }>(
    'select text from claims where embedding is not null'
  );
  assert.deepEqual(new Set(saved.rows.map((r) => r.text)), new Set(calls[0]));
  const retried = await claimVectors(claims);
  assert.equal(retried.size, claims.length);
  assert.deepEqual(
    [...calls[0], ...calls.slice(2).flat()],
    claims.map((c) => c.text)
  );
});
