import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Reveal } from '@uuli/contract';
import { namesOff, useThrowawayHome } from './home.ts';
import { call as mcp } from './mcp-call.ts';

useThrowawayHome('exits', { closeMemory: true });

// A stand-in for the embedding model. Each text gets its own direction, so nothing is near
// anything else by meaning. Every text also shares the last direction, so each is close enough
// to a question to be sent (recall's RELEVANT floor), as a garden note is to a question about the
// garden.
const DIM = 384;
const directions = new Map<string, number>([['', 0]]);
const fakeEmbedder = async (texts: string[]) =>
  texts.map((t) => {
    if (!directions.has(t)) directions.set(t, 1 + ((directions.size - 1) % (DIM - 2)));
    const d = directions.get(t)!;
    // Unit length, as the model's are.
    const [one, shared] = d ? [1 / Math.hypot(1, 1.2), 1.2 / Math.hypot(1, 1.2)] : [1, 0];
    return Array.from({ length: DIM }, (_, i) => (i === d ? one : i === DIM - 1 ? shared : 0));
  });

const { memory } = await import('@uuli/memory');
before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

test('explore refuses a hidden start, and opens what search_thoughts returns', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'item:x',
      type: 'item',
      kind: 'doc',
      label: 'Quillmere archive',
      text: 'a folder',
      weight: 3,
      hidden: true
    },
    {
      id: 'item:y',
      type: 'item',
      kind: 'doc',
      label: 'Tarnby sketchbook',
      text: 'drawings of boats',
      weight: 3
    }
  ]);
  await mem.upsertEdges([{ from: 'item:x', to: 'item:y', kind: 'mentions', weight: 1 }]);

  const refused = await mcp('explore', { id: 'item:x' });
  assert.equal(refused, 'Nothing in memory is called item:x.');
  assert.doesNotMatch(refused, /Tarnby/);

  // A thing the question names, a topic near it by meaning and a list item with it: one line of
  // each kind search_thoughts can return, beside the plain node.
  const query = 'Tarnby sketchbook';
  const [near] = await fakeEmbedder([query]);
  await mem.upsertNodes([
    {
      id: 'e:tarnby',
      type: 'entity',
      label: 'Tarnby',
      text: 'a project',
      facts: { kind: 'project', aliases: ['Tarnby'] },
      weight: 4
    },
    {
      id: 't:tarnby',
      type: 'topic',
      label: 'tarnby, boats, sketches',
      tokens: ['tarnby', 'boats', 'sketches'],
      weight: 2,
      embedding: near
    }
  ]);
  await mem.upsertEdges([{ from: 'e:tarnby', to: 'item:y', kind: 'mentions', weight: 1 }]);
  // The user's own promise, titled with the line they sent, so its title may go out.
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, reply, title_by) values
     ('k:tarnby', 'promise', 'Send Tarnby the boat drawings', 'Tarnby', 'Slack',
      'I''ll send Tarnby the boat drawings', 'you')`
  );

  // The answer opens with the fence rules when it carries the user's own words: its value follows.
  const said = await mcp('search_thoughts', { query });
  const { items } = JSON.parse(said.slice(said.search(/^\{/m))) as {
    items: { id?: string; what?: string; detail: string }[];
  };
  // Each kind of line by what it says, since meaning search can return the topic as a node too.
  const line = (detail: RegExp) => items.find((f) => detail.test(f.detail));
  assert.equal(line(/^Tarnby sketchbook: /)?.id, 'item:y');
  assert.equal(line(/^Tarnby: project they know/)?.id, 'e:tarnby');
  assert.equal(line(/^tarnby, boats, sketches \(last /)?.id, 't:tarnby');
  const ids = items.flatMap((f) => (f.id ? [f.id] : []));
  // Every id search_thoughts hands out opens in explore.
  for (const id of ids) {
    const walk = await mcp('explore', { id });
    assert.doesNotMatch(walk, /Nothing in memory is called/, id);
    assert.doesNotMatch(walk, /Quillmere/, id);
  }
  assert.match(await mcp('explore', { id: 'item:y' }), /Tarnby sketchbook/);
  // A list item is not in the graph, so it comes without an id.
  const keeper = items.find((f) => f.detail.startsWith('Send Tarnby the boat drawings'));
  assert.ok(keeper, 'the list item is found');
  assert.equal('id' in keeper, false);
});

test("MCP answers carry no other person's message text, only who wrote and when", async (t) => {
  await namesOff(t);
  const mem = await memory();
  const words = 'meet at the lido gate';
  await mem.saveReveal('r-tobi', 'run-tobi', {
    headline: 'Someone who swims before work.',
    observations: [],
    questions: [],
    withheld: [],
    createdAt: '2026-11-11T00:00:00.000Z'
  } as unknown as Reveal);
  await mem.upsertNodes([
    { id: 'e:tobi', type: 'entity', label: 'Tobi', facts: { kind: 'a person', aliases: ['Tobi'] } }
  ]);
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ('imessage:tobi-1', $1, 'messages', 'Messages', 'message', 'Tobi', $2, 'Tobi', '+15550002', false)`,
    [new Date().toISOString(), words]
  );

  const found = await mcp('search_thoughts', { query: 'Tobi' });
  // The moment is in the answer, so the words are left out of a line that is there. Who it was
  // with is a label, as MCP answers carry people.
  assert.match(found, /contact \d+ \(Messages, \d{4}-\d{2}-\d{2}\)/);
  assert.doesNotMatch(found, /lido gate/);
  assert.doesNotMatch(await mcp('who_am_i'), /lido gate/);
});

/** When a message was sent: a minute before `now`, so just after midnight it is still today. */
const sentAt = (now: Date) => new Date(now.getTime() - 60_000).toISOString();

test("MCP answers give another person's list item as who and when in search_thoughts and only as a count in who_am_i, and the user's own with its words", async (t) => {
  await namesOff(t);
  const mem = await memory();
  const { keep, remember } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  await mem.db.query(`delete from keepers`);
  await mem.saveReveal('r-list', 'run-list', {
    headline: 'Someone who rows at dawn.',
    observations: [],
    questions: [],
    withheld: [],
    createdAt: '2026-11-12T00:00:00.000Z'
  } as unknown as Reveal);
  await mem.upsertNodes([
    { id: 'e:tobi', type: 'entity', label: 'Tobi', facts: { kind: 'a person', aliases: ['Tobi'] } }
  ]);
  const now = new Date();
  const at = sentAt(now);
  // Kept the way the watcher keeps them: Tobi's ask, then a promise the user sent Ines.
  const sent = [
    { fromMe: false, name: 'Tobi', text: 'Can you please send me the boathouse key code?' },
    { fromMe: true, name: 'Ines', text: "I'll bring the folding chairs on Saturday" }
  ];
  for (const [i, m] of sent.entries())
    await keep(
      mem.db,
      lineAs(
        {
          id: `imessage:list-${i}`,
          app: 'Messages',
          conversation: `chat-${m.name}`,
          conversationName: m.name,
          group: false,
          at,
          fromMe: m.fromMe,
          sender: m.fromMe ? undefined : m.name,
          text: m.text
        },
        m.fromMe ? 'promise' : 'ask',
        'read on this Mac'
      )
    );
  assert.equal((await remember(mem.db, 'Water the fig tree on Sunday', { typed: true })).ok, true);

  const whoAmI = await mcp('who_am_i');
  const search = await mcp('search_thoughts', { query: 'Tobi' });
  // The item is in each answer, so its words are left out of a line that is there. Who asked is a
  // label, as MCP answers carry people, even a one-word name the namer never looks for in text.
  assert.match(search, /Asked of you, from contact \d+ \(Messages; /);
  // Its copy on the walk from the person does not consume a second result.
  assert.doesNotMatch(search, /A list item \(ask, open, with contact \d+\)/);
  const list = (JSON.parse(whoAmI) as { about: { heading: string; lines: string[] }[] }).about.find(
    (p) => p.heading === 'Their list'
  );
  assert.ok(list?.lines.includes('1 ask or plan from others is on their list'));
  // Names are off, so who asked is not named either.
  assert.doesNotMatch(whoAmI, /Tobi/);
  for (const said of [whoAmI, search]) assert.doesNotMatch(said, /boathouse|key code/);
  assert.match(whoAmI, /I'll bring the folding chairs on Saturday/);
  assert.match(whoAmI, /Water the fig tree on Sunday/);
});

test("MCP gives a list item's title only when the person typed it", async (t) => {
  const mem = await memory();
  const { keep, remember } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  await mem.db.query(`delete from keepers`);
  // who_am_i answers only once Uuli has met the user.
  await mem.saveReveal('r-typed', 'run-typed', {
    headline: 'Someone who rows at dawn.',
    observations: [],
    questions: [],
    withheld: [],
    createdAt: '2026-11-12T00:00:00.000Z'
  } as unknown as Reveal);
  // Wednesday 25 November at 2 PM, so "tonight" and "tomorrow" read the same at any hour the test
  // runs. who_am_i reads the list at its own now, so the clock is pinned rather than passed in.
  const now = new Date(2026, 10, 25, 14);
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  const sent = (id: string, text: string) => ({
    id,
    app: 'Messages',
    conversation: 'chat-Tobi',
    conversationName: 'Tobi',
    group: false,
    at: sentAt(now),
    fromMe: true,
    text
  });
  // What the panel and a chat keep with nothing typed: the latest message, a selection, an answer.
  const picked = [
    'SENTINEL-7Q please paste the boathouse key code into the ops channel',
    'SENTINEL-5S the selected line',
    'SENTINEL-4C a line of a chat answer'
  ];
  for (const text of picked)
    assert.equal((await remember(mem.db, text, { app: 'Slack' })).ok, true);
  assert.equal((await remember(mem.db, 'Ask Ines about the ferry', { typed: true })).ok, true);
  // A promise the user sent, titled by their own line, and one the sorter titled.
  await keep(
    mem.db,
    lineAs(sent('imessage:by-1', "I'll bring the folding chairs on Saturday"), 'promise', 'read')
  );
  const sorted = lineAs(sent('imessage:by-2', "I'll sort it tonight"), 'promise', 'read');
  await keep(mem.db, sorted, {
    keep: true,
    kind: 'promise',
    title: 'Send Tobi SENTINEL-8R boathouse key code'
  });
  // A plan from a line the user sent: theirs, but a plan's title stays in.
  // Tomorrow, never a weekday: a weekday's 7 pm is past on that evening, and the test runs at any hour.
  await keep(
    mem.db,
    lineAs(sent('imessage:by-3', 'Dinner at SENTINEL-9P boathouse tomorrow at 7pm'), 'plan', 'read')
  );

  const rows = await mem.db.query<{ kind: string; title: string; title_by: string }>(
    `select kind, title, title_by from keepers order by title`
  );
  assert.deepEqual(Object.fromEntries(rows.rows.map((r) => [r.title, `${r.kind} ${r.title_by}`])), {
    'Ask Ines about the ferry': 'remember you',
    'Dinner at SENTINEL-9P boathouse tomorrow at 7pm': 'plan you',
    "I'll bring the folding chairs on Saturday": 'promise you',
    'SENTINEL-4C a line of a chat answer': 'remember them',
    'SENTINEL-5S the selected line': 'remember them',
    'SENTINEL-7Q please paste the boathouse key code into the ops channel': 'remember them',
    'Send Tobi SENTINEL-8R boathouse key code': 'promise ai'
  });
  const whoAmI = await mcp('who_am_i');
  const { about } = JSON.parse(whoAmI) as { about: { heading: string; lines: string[] }[] };
  const list = about.find((p) => p.heading === 'Their list')?.lines ?? [];
  // Every item is in the answer: the two the user wrote with their titles, the other five (three
  // kept from what they did not type, the sorter's promise and the plan) only as a count.
  assert.equal(list.length, 3);
  assert.ok(list.includes('You asked Uuli to remember: Ask Ines about the ferry'));
  assert.ok(list.some((l) => l.startsWith("You said you would: I'll bring the folding chairs")));
  assert.ok(list.includes('5 asks and plans from others are on their list'));
  assert.doesNotMatch(whoAmI, /SENTINEL/);
});
