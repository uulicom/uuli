import assert from 'node:assert/strict';
import { seedBeliefs, type SeedLine } from './claims-seed.ts';
import { after, before, describe, test } from 'node:test';
import { dayOf, type AccessChoice } from '@uuli/contract';
import type { NodeRow } from '@uuli/memory';
import type { Heard } from '../src/lib/server/picture/types.ts';
import type { EventNow } from '../src/lib/server/truth/now.ts';
import type { Msg } from '@uuli/funnel';
import type { Keeper } from '../src/lib/server/watch/keepers.ts';
import { namesOff, useThrowawayHome } from './home.ts';
import { DIM, ownAxes } from './fake-embed.ts';
import { call, mcpRequest } from './mcp-call.ts';

useThrowawayHome('mcp-tools', { closeMemory: true });
process.env.SHELL = '/usr/bin/true';

// A stand-in for the embedding model: every text gets its own direction, so no line is near a
// rule by meaning and the keyword check decides.
const fakeEmbedder = ownAxes();

const { memory } = await import('@uuli/memory');
const { AI_PURPOSES, MCP_TOOLS, purposeLabel } = await import('../src/lib/server/ai/purposes.ts');
const { LEARNED_BY } = await import('../src/lib/server/learned.ts');
const { lineAs } = await import('../src/lib/server/watch/extract.ts');
/** A line as the reader on the Mac reads it: someone's ask of the user, or the user's own promise. */
const asRead = (m: Msg, _now?: Date) => [
  lineAs(m, m.fromMe ? 'promise' : 'ask', m.fromMe ? 'you said you would' : 'someone asked')
];
const { answer, keep } = await import('../src/lib/server/watch/keepers.ts');
const { POST: remember } = await import('../src/routes/api/remember/+server.ts');
const store = await import('../src/lib/server/cares/store.ts');
const { TOLD, careOrigin } = await import('../src/lib/cares/told-words.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { HEADINGS, recallParts } = await import('../src/lib/server/recall/prompt.ts');
const { GUESS_MARK } = await import('../src/lib/server/picture/guess.ts');
const { MODEL_CHARS, MODEL_PARTS, aboutOf, calendarOf, modelLines, packModel } =
  await import('../src/lib/server/person-model.ts');
const { omittedLines } = await import('../src/lib/server/recall/prompt.ts');
const { fence, wordsRule } = await import('../src/lib/server/their-words.ts');
before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

const DAY_MS = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

/** One JSON-RPC request to the MCP server, through its real handler with the real token. */
async function rpc(method: string, params: Record<string, unknown>) {
  return (await (await mcpRequest(method, params)).json()) as {
    result?: { content?: { text: string }[]; tools?: { name: string }[]; isError?: boolean };
  };
}

/** The value an answer carries, after the rules a fenced answer opens with. */
const answerValue = <T>(text: string): T => JSON.parse(text.slice(text.search(/^[[{]/m))) as T;

async function ledgerRows(purpose: string): Promise<number> {
  const r = await (
    await memory()
  ).db.query<{ n: number }>(`select count(*)::int as n from egress where purpose = $1`, [purpose]);
  return r.rows[0].n;
}

function belief(over: Partial<SeedLine> & Pick<SeedLine, 'id' | 'statement'>): SeedLine {
  return {
    about: [],
    kind: 'fact',
    confidence: 'high',
    status: 'confirmed',
    evidence: [],
    since: '2026-11-10T09:00:00.000Z',
    lastConfirmed: '2026-11-12T09:00:00.000Z',
    receipts: [],
    by: 'you',
    ...over
  };
}

/** A POST to one of the app's routes through its handler, as the screens send it. */
async function post<H extends (event: never) => Promise<Response>>(
  handler: H,
  url: string,
  body: unknown
) {
  // The handlers read only the request.
  const event = {
    request: new Request(`http://127.0.0.1${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  } as Parameters<H>[0];
  const res = await handler(event);
  return (await res.json()) as { ok: boolean; id?: string };
}

test("how_i_work gives what the user told Uuli, lines they confirmed and a heard line marked as Uuli's guess, never the voice guide or a writing piece", async () => {
  const mem = await memory();
  await seedBeliefs([
    belief({ id: 'b:told', statement: 'I like short replies with the answer first' }),
    belief({
      id: 'b:learned-yes',
      statement: 'You cycle to the studio',
      by: LEARNED_BY,
      since: '2026-11-14T18:00:00.000Z',
      lastConfirmed: '2026-11-14T18:00:00.000Z'
    }),
    belief({
      id: 'b:learned-heard',
      statement: 'You hate early meetings',
      by: LEARNED_BY,
      status: 'heard',
      lastConfirmed: '2026-11-10T09:00:00.000Z'
    })
  ]);
  await mem.setSetting('writing-state', { guide: { overall: 'Write like GUIDECANARY' } });
  await mem.setSetting('writing-choice', { edits: { overall: 'Sound like EDITCANARY' } });
  await mem.db.query(
    `insert into writing (id, source, register, text, words) values ('w:1', 'messages', 'texting', 'see you at PIECECANARY', 4)`
  );

  const before = await ledgerRows('mcp:how_i_work');
  const text = await call('how_i_work');
  const told = (JSON.parse(text) as { told: { statement: string; said: string }[] }).told;
  // In the order they were said.
  assert.deepEqual(
    told.map((t) => [t.statement, t.said]),
    [
      [`You hate early meetings ${GUESS_MARK}`, 'said in a chat on 2026-11-10'],
      ['I like short replies with the answer first', 'you told Uuli'],
      ['You cycle to the studio', 'said in a chat on 2026-11-14']
    ]
  );
  assert.doesNotMatch(text, /CANARY/);
  assert.equal((await ledgerRows('mcp:how_i_work')) - before, 1, 'one ledger row');
});

test('my_list gives the open list in its sections, and a title only when the user typed it', async (t) => {
  await namesOff(t);
  // Wednesday 25 November at 2 PM, so "by fri" and "tonight" read the same at any hour the test
  // runs. Remember and my_list read their own now, so the clock is pinned rather than passed in.
  const now = new Date(2026, 10, 25, 14);
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  const mem = await memory();

  // Typed into Your list's box: the user's own words.
  assert.ok(
    (await post(remember, '/api/remember', { text: 'Book the Sintra train', typed: true })).ok
  );
  // The panel's Remember on the latest message: the other person's words, with the message kept as
  // the item's detail.
  assert.ok(
    (
      await post(remember, '/api/remember', {
        text: 'can you send the deck by fri',
        context: 'Priya: can you send the deck by fri DETAILCANARY'
      })
    ).ok
  );
  // An ask from Marco, kept by the watcher from his message as the reader on the Mac read it.
  const asked = asRead(
    {
      id: 'imessage:701',
      app: 'Messages',
      conversation: 'chat-marco-list',
      conversationName: 'Marco',
      group: false,
      at: new Date(now.getTime() - 60_000).toISOString(),
      fromMe: false,
      sender: 'Marco',
      text: 'Can you review the Lisbon contract by Friday?'
    },
    now
  );
  assert.equal(asked.length, 1, "Marco's line is one ask");
  assert.ok(await keep(mem.db, asked[0]));
  // The user's own promise, in another conversation, titled by the AI sorter.
  const promised = asRead(
    {
      id: 'imessage:702',
      app: 'Messages',
      conversation: 'chat-sam-list',
      conversationName: 'Sam',
      group: false,
      at: new Date(now.getTime() - 60_000).toISOString(),
      fromMe: true,
      sender: 'Me',
      text: "I'll send you the slides tonight"
    },
    now
  );
  assert.equal(promised.length, 1, 'the line is one promise');
  assert.ok(
    await keep(mem.db, promised[0], {
      keep: true,
      kind: 'promise',
      title: 'Send Sam the quarterly slides'
    })
  );
  const byKind = await mem.db.query<{ kind: string; title_by: string }>(
    `select kind, title_by from keepers order by kind, title_by`
  );
  assert.deepEqual(
    byKind.rows.map((r) => `${r.kind}:${r.title_by}`),
    ['ask:them', 'promise:ai', 'remember:them', 'remember:you'],
    'each item was written by its production path'
  );

  const text = await call('my_list');
  // A title the user wrote is fenced, so the fence rule comes before the answer.
  const list = JSON.parse(text.slice(text.indexOf('{'))) as Record<string, unknown>;
  const entries = ['waiting_on_you', 'you_are_on_it', 'dates_ahead', 'older_asks'].flatMap(
    (section) => list[section] as { what: string; kind: string; who?: string }[]
  );
  assert.deepEqual(
    entries
      .map((i) => /^You: <(their_words_\w+)>(.*)<\/\1>$/.exec(i.what)?.[2])
      .filter((what) => what === 'Book the Sintra train'),
    ['Book the Sintra train'],
    'the user\'s own typed title is given, fenced after "You:"'
  );
  assert.equal(entries.length, 4, 'every open item is given');
  assert.ok(
    entries.some((i) => i.kind === 'ask' && /^An ask from contact \d+$/.test(i.what)),
    "Marco's ask says what kind it is and from whom, never his words"
  );
  for (const words of [/deck/i, /Lisbon/, /quarterly/, /slides/, /DETAILCANARY/, /Marco/]) {
    assert.doesNotMatch(text, words);
  }
});

test("working_on names this window's projects from what memory keeps, with commits, lines, sessions and topics", async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'item:repo-atlas',
      type: 'item',
      kind: 'repo',
      label: 'atlas',
      at: ago(3),
      facts: {
        commits90d: 12,
        agentCommits90d: 7,
        linesAdded90d: 900,
        linesRemoved90d: 100,
        topFolders: 'apps'
      }
    },
    {
      id: 'item:repo-old',
      type: 'item',
      kind: 'repo',
      label: 'oldharbour',
      at: ago(20),
      facts: { commits90d: 40 }
    },
    {
      id: 'item:agent-atlas',
      type: 'item',
      kind: 'agent-project',
      label: 'atlas agents',
      at: ago(2),
      facts: { sessions30d: 2, turns30d: 9, prs30d: 1 }
    },
    {
      id: 't:sourdough',
      type: 'topic',
      label: 'sourdough, starter, hydration',
      at: ago(3),
      facts: { last: ago(3) }
    },
    // A last day that is not a date is left out, and never fails the tool.
    {
      id: 't:broken-last',
      type: 'topic',
      label: 'broken, last, day',
      at: ago(3),
      facts: { last: '' }
    },
    {
      id: 't:word-last',
      type: 'topic',
      label: 'word, last, day',
      at: ago(3),
      facts: { last: 'yesterday' }
    }
  ]);

  const got = JSON.parse(await call('working_on', { days: 7 })) as {
    days: number;
    projects: Record<string, unknown>[];
    topics: { what: string }[];
  };
  assert.equal(got.days, 7);
  assert.deepEqual(
    got.projects.map(({ last: _, ...p }) => p),
    [
      {
        id: 'item:agent-atlas',
        what: 'atlas agents',
        span_days: 30,
        sessions: 2,
        typed: 9,
        prs: 1
      },
      {
        id: 'item:repo-atlas',
        what: 'atlas',
        span_days: 90,
        commits: 12,
        with_agent: 7,
        lines: 1000,
        folders: 'apps'
      }
    ]
  );
  assert.deepEqual(
    got.topics.map((t) => t.what),
    ['sourdough, starter, hydration']
  );
});

test("working_on states each repo's first commit", async () => {
  await (
    await memory()
  ).upsertNodes([
    {
      id: 'item:repo-kiln',
      type: 'item',
      kind: 'repo',
      label: 'kiln',
      at: ago(1),
      facts: { commits90d: 5, firstCommit: '2026-11-03', lastCommit: '2026-11-24' }
    }
  ]);
  const got = JSON.parse(await call('working_on', { days: 7 })) as {
    projects: { id: string; first?: string; span_days?: number }[];
  };
  const kiln = got.projects.find((p) => p.id === 'item:repo-kiln');
  assert.equal(kiln?.span_days, 90);
  assert.equal(kiln?.first, '2026-11-03');
});

test('every date working_on gives is the day the user lived it, never a UTC instant', async () => {
  // Times in the zone the test runs in, two and three days back: 00:30 and 23:30 fall on another
  // UTC day in any zone but UTC, so a UTC day fails there, and an instant fails in every zone.
  const local = (daysBack: number, hour: number) => {
    const d = new Date();
    d.setDate(d.getDate() - daysBack);
    d.setHours(hour, 30, 0, 0);
    const two = (n: number) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    return { iso: d.toISOString(), day };
  };
  const early = local(2, 0);
  const late = local(3, 23);
  await (
    await memory()
  ).upsertNodes([
    {
      id: 'item:repo-loom',
      type: 'item',
      kind: 'repo',
      label: 'loom',
      at: early.iso,
      facts: { commits90d: 3, firstCommit: '2026-11-04' }
    },
    {
      id: 'item:agent-loom',
      type: 'item',
      kind: 'agent-project',
      label: 'loom agents',
      at: late.iso,
      facts: { sessions30d: 1 }
    },
    {
      id: 't:glaze',
      type: 'topic',
      label: 'glaze, kiln, cone',
      at: early.iso,
      facts: { last: late.iso }
    }
  ]);
  const got = JSON.parse(await call('working_on', { days: 7 })) as {
    projects: { id: string; first?: string; last: string }[];
    topics: { what: string; last: string }[];
  };
  const dates = [
    ...got.projects.flatMap((p) => [p.last, ...(p.first ? [p.first] : [])]),
    ...got.topics.map((x) => x.last)
  ];
  for (const date of dates) assert.match(date, /^\d{4}-\d{2}-\d{2}$/, JSON.stringify(got));
  const byId = (id: string) => got.projects.find((p) => p.id === id);
  assert.deepEqual(
    [byId('item:repo-loom')?.first, byId('item:repo-loom')?.last, byId('item:agent-loom')?.last],
    ['2026-11-04', early.day, late.day]
  );
  assert.equal(got.topics.find((x) => x.what === 'glaze, kiln, cone')?.last, late.day);
});

test('search_thoughts takes about, and keeps the title rule', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:p-marco',
      type: 'entity',
      kind: 'person',
      label: 'Marco',
      facts: { kind: 'person', aliases: ['Marco'] }
    },
    {
      id: 'e:halden',
      type: 'entity',
      kind: 'project',
      label: 'Halden',
      text: 'the studio rebrand',
      facts: { kind: 'project' }
    }
  ]);
  await mem.upsertEdges([{ from: 'e:halden', to: 'e:p-marco', kind: 'mentions', weight: 1 }]);
  const now = new Date();
  const line = (id: string, fromMe: boolean, text: string, minutes: number) => ({
    id,
    app: 'Messages',
    conversation: 'chat-marco',
    conversationName: 'Marco',
    group: false,
    at: new Date(now.getTime() - minutes * 60_000).toISOString(),
    fromMe,
    sender: fromMe ? 'Me' : 'Marco',
    text
  });
  // The user's own promise to Marco, then done, so only the walk from Marco carries it.
  const promise = asRead(line('imessage:901', true, "I'll send the moodboard tomorrow", 30), now);
  assert.equal(promise.length, 1, 'the line is one promise');
  const id = await keep(mem.db, promise[0]);
  assert.ok(id);
  await answer(mem.db, id, 'done');
  // Marco's ask, kept after the promise so the promise cannot be read as the user's yes to it.
  const asked = asRead(line('imessage:902', false, 'Can you send the gate code 4417?', 10), now);
  assert.equal(asked.length, 1, "Marco's line is one ask");
  assert.ok(await keep(mem.db, asked[0]));

  const withAbout = await call('search_thoughts', { query: "What's open?", about: ['e:p-marco'] });
  assert.match(withAbout, /moodboard/);
  assert.doesNotMatch(withAbout, /4417/);
  const without = await call('search_thoughts', { query: "What's open?" });
  assert.doesNotMatch(without, /moodboard/);
  assert.doesNotMatch(without, /4417/);
});

test("search_thoughts and my_list name no one by first name in an item's why, its line or the day", async (t) => {
  // Pinned, as the my_list row is, so what that row kept for "by fri" is not overdue here at any
  // hour the test runs, and only this row's two asks carry an overdue why.
  const now = new Date(2026, 10, 25, 14);
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  const mem = await memory();
  const peopleBefore = await mem.getSetting('people');
  await mem.setSetting('people', { shareNames: false, about: {} });
  // Overdue whatever the clock says, so each item sits in Now or Today, where its why is said.
  const overdue = { day: dayOf(new Date(now.getTime() - 3 * DAY_MS)) };
  const ask = (id: string, sender: string) =>
    asRead(
      {
        id,
        app: 'Messages',
        conversation: `chat-${id}`,
        conversationName: sender,
        group: false,
        at: new Date(now.getTime() - 60_000).toISOString(),
        fromMe: false,
        sender,
        text: 'Can you sign the consent form?'
      },
      now
    );
  const ids: string[] = [];
  for (const [id, sender] of [
    ['imessage:why-1', 'Ollie Brannigan'],
    ['imessage:why-2', 'Jess']
  ]) {
    const [c] = ask(id, sender);
    const kept = await keep(mem.db, c, {
      keep: true,
      kind: 'ask',
      title: 'Sign the consent form',
      due: overdue
    });
    assert.ok(kept, `the ask from ${sender} is kept`);
    ids.push(kept);
  }
  // A message from Jess today, which the day block says by who it was with.
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ('imessage:why-3', $1, 'messages', 'Messages', 'message', 'Jess', 'see you', 'Jess', 'chat-why-3', false)`,
    [now.toISOString()]
  );
  try {
    const found = await call('search_thoughts', {
      query: 'overdue'
    });
    // The day comes when the connected AI asks for it: search_thoughts reads no day from words.
    const day = await call('my_day', {});
    const listed = await call('my_list');
    const list = JSON.parse(listed.slice(listed.indexOf('{'))) as Record<
      string,
      { why?: string }[]
    >;
    const whys = Object.values(list)
      .filter(Array.isArray)
      .flat()
      .flatMap((e) => (e.why ? [e.why] : []));
    assert.deepEqual(
      {
        names: [found, day, ...whys].flatMap((t) => t.match(/Ollie|Brannigan|Jess/g) ?? []),
        // Each why, line and day line is still there, with a role for the person.
        searchWhys: found.match(/Asked of you, from contact \d+, .*Why: contact \d+ · overdue/g)
          ?.length,
        searchDay: /1 message \(contact \d+, Messages\)/.test(day),
        listWhys: whys.filter((w) => /^contact \d+ · overdue$/.test(w)).length >= 2
      },
      { names: [], searchWhys: 2, searchDay: true, listWhys: true }
    );
  } finally {
    await mem.db.query(`delete from keepers where id = any($1)`, [ids]);
    await mem.db.query(`delete from moments where id = 'imessage:why-3'`);
    if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', peopleBefore);
  }
});

test('search_thoughts, explore and list_buckets say a one-word person as a label, and a chat still names them', async (t) => {
  // Pinned, since one question says "tonight", which reads the user day the clock is in.
  const now = new Date(2026, 10, 25, 14);
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  const mem = await memory();
  const { embedOne } = await import('@uuli/models');
  const peopleBefore = await mem.getSetting('people');
  await mem.setSetting('people', { shareNames: false, about: {} });
  // A person as the people processor writes one: the id comes from a handle, never the name.
  const tobi = 'e:p-0a1b2c3d4e5f';
  const handle = '+15550199';
  // Only this question reaches Tobi by meaning, so the line it brings is a meaning hit.
  const byMeaning = 'boat keys tonight';
  await mem.upsertNodes([
    {
      id: tobi,
      type: 'entity',
      kind: 'person',
      label: 'Tobi',
      bucket: 'people',
      weight: 100,
      facts: { kind: 'person', aliases: ['Tobi', 'Tobes'], handles: [handle] },
      embedding: await embedOne(byMeaning, { query: true })
    },
    {
      id: 'e:boathouse',
      type: 'entity',
      kind: 'project',
      label: 'Boathouse',
      facts: { kind: 'project' }
    }
  ]);
  await mem.upsertEdges([{ from: 'e:boathouse', to: tobi, kind: 'mentions', weight: 1 }]);
  const sent = new Date(now.getTime() - 3_600_000).toISOString();
  await mem.appendEvents(
    [1, 2, 3].map((i) => ({
      id: `imessage:tobi-count-${i}`,
      at: sent,
      seen: sent,
      source: 'messages',
      kind: 'message',
      handles: [handle],
      body: {}
    }))
  );
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ('imessage:tobi-said', $1, 'messages', 'Messages', 'message', 'Tobi', 'on my way', 'Tobi', 'chat-tobi', false)`,
    [sent]
  );
  const [ask] = asRead(
    {
      id: 'imessage:tobi-ask',
      app: 'Messages',
      conversation: 'chat-tobi',
      conversationName: 'Tobi',
      group: false,
      at: sent,
      fromMe: false,
      sender: 'Tobi',
      text: 'Can you bring the spare oar?'
    },
    now
  );
  const asked = await keep(mem.db, ask);
  assert.ok(asked, "Tobi's ask is kept");
  // Each question reaches Tobi by one way: his name, a neighbour, the people line, a meaning hit.
  const questions = {
    named: 'Tobi',
    neighbour: 'Boathouse',
    people: 'Who do I message most?',
    hit: byMeaning
  };
  try {
    const search = Object.fromEntries(
      await Promise.all(
        Object.entries(questions).map(async ([k, query]) => [
          k,
          await call('search_thoughts', { query, limit: 30 })
        ])
      )
    ) as Record<keyof typeof questions, string>;
    const explored = JSON.parse(await call('explore', { id: 'e:boathouse' })) as {
      nodes: { id: string; what: string }[];
    };
    const buckets = JSON.parse(await call('list_buckets')) as {
      id: string;
      strongest: string[];
    }[];
    const label = /^contact \d+$/;
    assert.deepEqual(
      {
        names: [
          ...Object.values(search),
          JSON.stringify(explored),
          JSON.stringify(buckets)
        ].flatMap((t) => t.match(/Tobi/g) ?? []),
        // Each line is still there, with a label for Tobi.
        start: /contact \d+: person they know, also called contact \d+"/.test(search.named),
        item: /Asked of you, from contact \d+/.test(search.named),
        moment: /"contact \d+ \(Messages, \d{4}-\d{2}-\d{2}\)"/.test(search.named),
        neighbour: /"what": "contact \d+"/.test(search.neighbour),
        people: /contact \d+: 3 messages in the last 90 days/.test(search.people),
        hit: /"what": "contact \d+"/.test(search.hit),
        explore: label.test(explored.nodes.find((n) => n.id === tobi)?.what ?? ''),
        buckets: (buckets.find((b) => b.id === 'b:people')?.strongest ?? []).some((s) =>
          label.test(s)
        )
      },
      {
        names: [],
        start: true,
        item: true,
        moment: true,
        neighbour: true,
        people: true,
        hit: true,
        explore: true,
        buckets: true
      }
    );

    // A chat's gate names people as noted, so the same lines name Tobi.
    const chat = Object.fromEntries(
      await Promise.all(
        Object.entries(questions).map(async ([k, question]) => [
          k,
          (
            await recall(
              { purpose: 'chat', question, budget: 6000 },
              { gate: await openGate('chat'), now }
            )
          ).evidence.map((e) => e.text)
        ])
      )
    ) as Record<keyof typeof questions, string[]>;
    assert.deepEqual(
      {
        start: chat.named.includes('Tobi: person they know, also called Tobes'),
        item: chat.named.some((t) => t.endsWith('(ask, open, with Tobi)')),
        moment: chat.named.some((t) => t.startsWith('Tobi (Messages, ')),
        neighbour: chat.neighbour.includes('Tobi'),
        people: chat.people.includes('Tobi: 3 messages in the last 90 days'),
        // The person comes as the people sheet's line, which every chat question carries.
        hit: chat.hit.some((t) => t.startsWith('Tobi: '))
      },
      { start: true, item: true, moment: true, neighbour: true, people: true, hit: true }
    );
  } finally {
    await mem.db.query(`delete from keepers where id = $1`, [asked]);
    await mem.db.query(`delete from moments where id = 'imessage:tobi-said'`);
    await mem.db.query(`delete from events where id like 'imessage:tobi-count-%'`);
    await mem.db.query(`delete from nodes where id = any($1)`, [[tobi, 'e:boathouse']]);
    if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', peopleBefore);
  }
});

// Every tool but list_thoughts: a saved thought is the user's own kept words, names as written.
test('every MCP tool says a person the user typed by first name as their label, inside fenced words too', async () => {
  const mem = await memory();
  const peopleBefore = await mem.getSetting('people');
  const accessBefore = await mem.getSetting<AccessChoice>('access');
  await mem.setSetting('people', { shareNames: false, about: {} });
  await mem.setSetting('access', {
    ...(accessBefore ?? { sources: {}, folders: [] }),
    aiSeesList: true
  });
  // who_am_i answers only once Uuli has met the user.
  await mem.saveReveal('r:md', 'run:md', {
    headline: 'Someone who plans ahead.',
    observations: [],
    questions: [],
    withheld: []
  } as never);
  // Marco Diaz asked something, so Uuli knows him by his full name.
  const [ask] = asRead(
    {
      id: 'imessage:md-ask',
      app: 'Messages',
      conversation: 'chat-md',
      conversationName: 'Marco Diaz',
      group: false,
      at: ago(1 / 24),
      fromMe: false,
      sender: 'Marco Diaz',
      text: 'Hi, Marco Diaz here, can you check the venue booking?'
    },
    new Date()
  );
  assert.ok(ask, "Marco's line is an ask");
  const asked = await keep(mem.db, ask);
  assert.ok(asked);
  // The user's own words name him by his first name alone, written as it is stored.
  const typed = await post(remember, '/api/remember', {
    text: 'Send Marco the pricing slide',
    typed: true
  });
  assert.ok(typed.ok && typed.id);
  const care = await store.addCare('Getting home for Marco by 5:30');
  assert.ok(care.care);
  // A thought the user saved: their own words, which keep his name as they wrote it.
  const THOUGHT = 'Marco likes the window seat';
  // A line the user sent him, which search_thoughts's found brings back fenced after "You:".
  const query = 'what did i say about tuesday';
  await momentNear(query, {
    id: 'imessage:md-thanks',
    kind: 'message',
    title: 'You to Marco Diaz',
    detail: 'Thanks Marco Diaz, see you Tuesday',
    who: 'Marco Diaz',
    fromMe: true
  });
  const calls = async () => ({
    who_am_i: await call('who_am_i'),
    search_thoughts: await call('search_thoughts', { query }),
    how_i_work: await call('how_i_work'),
    my_rules: await call('my_rules'),
    my_list: await call('my_list'),
    list_buckets: await call('list_buckets'),
    explore: await call('explore', { id: 'b:people' }),
    working_on: await call('working_on'),
    my_day: await call('my_day'),
    app_time: await call('app_time'),
    set_due: await call('set_due', { id: asked, when: 'none' }),
    close_item: await call('close_item', { id: 'k:not-on-the-list' }),
    read_text: await call('read_text', { id: 'passage:not-kept' }),
    capture_thought: await call('capture_thought', { content: THOUGHT }),
    update_thought: await call('update_thought', { id: 'you:not-kept', content: 'x' }),
    forget_thought: await call('forget_thought', { id: 'you:not-kept' }),
    list_thoughts: await call('list_thoughts'),
    why_believe: await call('why_believe', { id: 'not-kept' }),
    thought_stats: await call('thought_stats')
  });
  try {
    const off: Record<string, string> = await calls();
    assert.deepEqual(
      Object.keys(off).sort(),
      Object.keys(MCP_TOOLS).sort(),
      'every tool is called'
    );
    const label = (await openGate('mcp:who_am_i')).name('Marco Diaz');
    const slide = await call('search_thoughts', { query: 'pricing slide' });
    assert.ok(slide.includes('Send ' + label + ' the pricing slide'));
    assert.doesNotMatch(slide, /Marco|Diaz/);
    assert.match(label, /^contact \d+$/);
    const has = (tool: string, said: string) => off[tool].includes(said);
    assert.deepEqual(
      {
        named: Object.entries(off).flatMap(([tool, said]) =>
          /\bmarco\b|\bdiaz\b/i.test(said) ? [tool] : []
        ),
        typed: ['who_am_i', 'my_list'].filter(
          (tool) => !has(tool, `Send ${label} the pricing slide`)
        ),
        care: ['who_am_i', 'how_i_work'].filter(
          (tool) => !has(tool, `Getting home for ${label} by 5:30`)
        ),
        // Inside the fences, which stay as they were.
        yours: new RegExp(`You: <(their_words_\\w+)>Thanks ${label}, see you Tuesday</\\1>`).test(
          off.search_thoughts
        ),
        theirs: new RegExp(`<(their_words_\\w+)>Hi, ${label} here, `).test(off.my_list)
      },
      { named: ['list_thoughts'], typed: [], care: [], yours: true, theirs: true }
    );
    assert.match(off.list_thoughts, new RegExp(THOUGHT));

    // A first name written as stored, as a whole word only; in lower case it is a word and goes
    // through; and one two known people share is neither.
    const seal = async (text: string) =>
      (await (await openGate('mcp:my_list')).sealValue(text)).text;
    assert.equal(await seal('ask Marco, not Marcos'), `ask ${label}, not Marcos`);
    assert.equal(await seal('ask marco, not Marcos'), 'ask marco, not Marcos');
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, from_me)
       values ('imessage:mr', $1, 'test', 'Messages', 'message', 'Marco Ruiz', 'hi', 'Marco Ruiz', false)`,
      [ago(1)]
    );
    assert.equal(await seal('Send Marco the slide'), 'Send someone the slide');

    // With names on, the user's words leave as they wrote them, never widened to the full name.
    await mem.setSetting('people', { shareNames: true, about: {} });
    const on = await calls();
    for (const tool of ['who_am_i', 'my_list'] as const)
      assert.ok(on[tool].includes('Send Marco the pricing slide'), `${tool}: ${on[tool]}`);
  } finally {
    await mem.db.query(`delete from keepers where id = any($1)`, [[asked, typed.id]]);
    await mem.db.query(`delete from cares where id = $1`, [care.care.id]);
    await mem.db.query(`delete from moments where id = any($1)`, [
      ['imessage:md-thanks', 'imessage:mr']
    ]);
    await mem.db.query(`delete from reveals where id = 'r:md'`);
    await mem.db.query(`delete from claims where source = 'you' and text = $1`, [THOUGHT]);
    await mem.setSetting('access', accessBefore ?? { sources: {}, folders: [] });
    if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', peopleBefore);
  }
});

/** The words `how_i_work` gives beside a care, so a test can tell a care's line from a told line's. */
const CARE_SAID = new Set([
  ...[TOLD.added, TOLD.saidSo, TOLD.fromAnswers].map((w) => w.toLowerCase()),
  'Uuli noticed this'
]);

/** The care lines `how_i_work` gives, each with what it says beside it. */
async function careLines(): Promise<{ statement: string; said: string }[]> {
  const got = JSON.parse(await call('how_i_work')) as {
    told: { statement: string; said: string }[];
  };
  return got.told.filter((t) => CARE_SAID.has(t.said));
}

/** The lines the prompt recall builds for `who_am_i` gives under "What matters to them". */
async function whoAmICares(): Promise<string[]> {
  const parts = recallParts(
    await recall(
      { purpose: 'mcp:who_am_i', budget: 6000 },
      { gate: await openGate('mcp:who_am_i'), withText: false }
    )
  );
  for (const p of parts)
    if (typeof p === 'object' && 'lines' in p && p.heading === HEADINGS.cares)
      return p.lines.map((l) => (typeof l === 'string' ? l : l.text));
  return [];
}

test('how_i_work also gives the cares the user confirmed or added, the preferences their answers formed and a care Uuli is sure of marked as its guess, never a declined one or a score', async () => {
  const mem = await memory();
  const now = new Date('2026-11-25T12:00:00.000Z');
  assert.ok((await store.addCare('Weekends are for family', now)).ok);
  // Uuli's guesses come in one reading: a reading drops a guess it did not find again. One names a
  // secret, so the gate holds it.
  await store.syncInferred(
    [
      {
        id: 'rules:said-yes',
        area: 'time',
        statement: 'You keep your evenings free',
        question: 'q?',
        evidence: [],
        score: 92
      },
      {
        id: 'rules:guess',
        area: 'time',
        statement: 'You like quiet mornings',
        question: 'q?',
        evidence: [],
        score: 90
      },
      {
        id: 'rules:key',
        area: 'time',
        statement: 'You keep the router password: orchard42 on a card',
        question: 'q?',
        evidence: [],
        score: 90
      }
    ],
    now
  );
  assert.ok(await store.answerCare('rules:said-yes', 'yes', now));
  // Preferences the answers to Uuli's questions formed, as the questions module keeps them.
  await mem.db.query(
    `insert into cares (id, area, statement, score, status, by, found, updated) values
       ('questions:first', 'standards', 'You like the answer first', 92, 'inferred', 'questions', $1, $1),
       ('questions:no', 'standards', 'You like DECLINEDCANARY detail', 86, 'declined', 'questions', $1, $1)`,
    [now.toISOString()]
  );
  const text = await call('how_i_work');
  assert.deepEqual(
    (await careLines()).map((t) => [t.statement, t.said]).toSorted(),
    [
      ['Weekends are for family', 'you added this'],
      ['You keep your evenings free', 'you said so'],
      ['You like the answer first', 'from your answers'],
      [`You like quiet mornings ${GUESS_MARK}`, 'Uuli noticed this']
    ].toSorted()
  );
  assert.doesNotMatch(text, /CANARY/);
  assert.doesNotMatch(text, /of 100/);
  assert.doesNotMatch(text, /router/i);
  const [row] = await mem.egress({ limit: 1 });
  assert.equal(row.purpose, 'mcp:how_i_work');
  assert.deepEqual(
    row.withheld,
    [{ category: 'credentials', count: 1 }],
    "the care the secret check holds is counted once on the answer's row"
  );

  await mem.db.query(`delete from cares`);
});

test("where a care came from has one home: its row's label, and how_i_work's said is that label lower-cased", async () => {
  assert.deepEqual(
    [
      careOrigin({ by: 'you', status: 'confirmed' }),
      careOrigin({ by: 'you', status: 'adjusted' }),
      careOrigin({ by: 'questions', status: 'inferred' }),
      careOrigin({ by: 'questions', status: 'confirmed' }),
      careOrigin({ by: 'questions', status: 'adjusted' }),
      careOrigin({ by: 'rules', status: 'confirmed' }),
      careOrigin({ by: 'ai', status: 'adjusted' }),
      careOrigin({ by: 'rules', status: 'inferred' })
    ],
    [
      TOLD.added,
      TOLD.added,
      TOLD.fromAnswers,
      TOLD.fromAnswers,
      TOLD.saidSo,
      TOLD.saidSo,
      TOLD.saidSo,
      null
    ]
  );
  const mem = await memory();
  const now = new Date('2026-11-25T12:00:00.000Z');
  assert.ok((await store.addCare('Mornings are for deep work', now)).ok);
  await store.syncInferred(
    [
      {
        id: 'rules:said',
        area: 'time',
        statement: 'You keep Fridays light',
        question: 'q?',
        evidence: [],
        score: 92
      }
    ],
    now
  );
  assert.ok(await store.answerCare('rules:said', 'yes', now));
  await mem.db.query(
    `insert into cares (id, area, statement, score, status, by, found, updated) values
       ('questions:origin', 'standards', 'You like short answers', 92, 'inferred', 'questions', $1, $1)`,
    [now.toISOString()]
  );
  try {
    const cares = await store.listCares();
    const label = (statement: string) => {
      const c = cares.find((x) => x.statement === statement);
      assert.ok(c, statement);
      return careOrigin(c)?.toLowerCase();
    };
    assert.deepEqual(
      (await careLines()).map((t) => [t.statement, t.said]).toSorted(),
      ['Mornings are for deep work', 'You keep Fridays light', 'You like short answers']
        .map((s) => [s, label(s)])
        .toSorted()
    );
  } finally {
    await mem.db.query(`delete from cares`);
  }
});

test("a care leaves with no part of a person's name when name sharing is off, through how_i_work and recall alike", async (t) => {
  await namesOff(t);
  const mem = await memory();
  const now = new Date('2026-11-25T12:00:00.000Z');
  const peopleBefore = await mem.getSetting('people');
  /** A care Uuli read about one person, which the user then confirmed. */
  const named = async (who: string, statement: string) => {
    await store.syncInferred(
      [{ id: 'people:x', area: 'people', statement, question: 'q?', who, evidence: [], score: 92 }],
      now
    );
    assert.ok(await store.answerCare('people:x', 'yes', now));
  };
  // Someone not on the People page leaves as the contact number every exit gives them; a name
  // stored in lower case is the same person.
  const labelOf = async (who: string) => (await openGate('mcp:who_am_i')).name(who);
  const sam = await labelOf('Sam Rivera');
  const will = await labelOf('Will');
  const samAlone = await labelOf('Sam');
  const ana = await labelOf('Ana de Souza');
  const rows: {
    row: string;
    shareNames: boolean;
    make: () => Promise<unknown>;
    expected: string;
  }[] = [
    {
      row: '1, full name',
      shareNames: false,
      make: () => named('Sam Rivera', 'You answer Sam Rivera within minutes'),
      expected: `You answer ${sam} within minutes`
    },
    {
      row: '2, first name only',
      shareNames: false,
      make: () => named('Sam Rivera', 'You call Sam on Sundays, before Samba class'),
      expected: `You call ${sam} on Sundays, before Samba class`
    },
    {
      row: '3, surname only',
      shareNames: false,
      make: () => named('Sam Rivera', 'You reply to Rivera before lunch'),
      expected: `You reply to ${sam} before lunch`
    },
    {
      row: '4, put in their words, naming the first name',
      shareNames: false,
      make: async () => {
        await named('Sam Rivera', 'You answer Sam Rivera within minutes');
        assert.ok((await store.sayItBetter('people:x', 'I answer Sam the same day', now)).ok);
      },
      expected: `I answer ${sam} the same day`
    },
    {
      row: '5, a name that is also a common word',
      shareNames: false,
      make: () => named('Will', 'You will see Will on Fridays'),
      // It hides rather than leaks: the common word goes with the name.
      expected: `You ${will} see ${will} on Fridays`
    },
    {
      row: '6, sharing on keeps the name',
      shareNames: true,
      make: () => named('Sam Rivera', 'You answer Sam Rivera within minutes'),
      expected: 'You answer Sam Rivera within minutes'
    },
    {
      row: '7, a care with no person',
      shareNames: false,
      make: () => store.addCare('Weekends are for family', now),
      expected: 'Weekends are for family'
    },
    {
      row: '8, a one-word name inside a longer word',
      shareNames: false,
      make: () => named('Sam', 'You call Sam before Samba class'),
      expected: `You call ${samAlone} before Samba class`
    },
    {
      row: '9, put in their words in lower case',
      shareNames: false,
      make: async () => {
        await named('Sam Rivera', 'You answer Sam Rivera within minutes');
        assert.ok((await store.sayItBetter('people:x', 'i answer sam the same day', now)).ok);
      },
      expected: `i answer ${sam} the same day`
    },
    {
      row: '10, a name in capitals',
      shareNames: false,
      make: () => named('Sam Rivera', 'You call SAM daily'),
      expected: `You call ${sam} daily`
    },
    {
      row: '11, a part of the name inside a longer word',
      shareNames: false,
      make: async () => {
        await named('Sam Rivera', 'You answer Sam Rivera within minutes');
        assert.ok((await store.sayItBetter('people:x', 'Samba night', now)).ok);
      },
      expected: 'Samba night'
    },
    {
      row: '12, a name stored in lower case',
      shareNames: false,
      make: () => named('sam rivera', 'I answer Sam the same day'),
      expected: `I answer ${sam} the same day`
    },
    {
      row: '13, a name with a particle',
      shareNames: false,
      make: () => named('Ana de Souza', 'I call Ana de Souza'),
      expected: `I call ${ana}`
    },
    {
      row: '14, sharing on keeps their words as written',
      shareNames: true,
      make: async () => {
        await named('Sam Rivera', 'You answer Sam Rivera within minutes');
        assert.ok((await store.sayItBetter('people:x', 'i answer sam the same day', now)).ok);
      },
      expected: 'i answer sam the same day'
    }
  ];

  // Every row is read before any is checked, so a failure shows each row that broke.
  const seen = [];
  for (const r of rows) {
    await mem.db.query(`delete from cares`);
    // No People page here, so the speaker gives no role.
    await mem.setSetting('people', { shareNames: r.shareNames, about: {} });
    await r.make();
    seen.push({
      row: r.row,
      how_i_work: (await careLines()).map((t) => t.statement),
      recall: await whoAmICares()
    });
  }
  assert.deepEqual(
    seen,
    rows.map((r) => ({ row: r.row, how_i_work: [r.expected], recall: [r.expected] }))
  );

  await mem.db.query(`delete from cares`);
  if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
  else await mem.setSetting('people', peopleBefore);
});

test('every tool is in one table and reads in words in What left this Mac', async () => {
  const listed = (await rpc('tools/list', {})).result?.tools?.map((t) => t.name) ?? [];
  assert.deepEqual(listed.toSorted(), Object.keys(MCP_TOOLS).toSorted());
  assert.equal(purposeLabel('mcp:my_list'), 'Your AI asked for your list');
  assert.equal(purposeLabel('mcp:close_item'), 'Your AI closed an item on your list');
  assert.equal(purposeLabel('mcp:set_due'), 'Your AI set when an item is due');
  // A row written by a tool no longer served still reads.
  assert.equal(purposeLabel('mcp:old_tool'), 'Your AI asked Uuli (old_tool)');
});

test('a retired purpose still reads in words in What left this Mac, and is never a live one', () => {
  assert.equal(purposeLabel('reply'), 'A reply you asked Uuli to draft');
  assert.equal(Object.hasOwn(AI_PURPOSES, 'reply'), false);
  assert.equal(purposeLabel('ready'), AI_PURPOSES.ready.label);
  // Something that was never a purpose reads as it was stored.
  assert.equal(purposeLabel('never-a-purpose'), 'never-a-purpose');
});

test('search_thoughts says what it had no room for, and says nothing of it when all of it fit', async () => {
  const fits = answerValue<{
    items?: unknown[];
    not_included?: string[];
  }>(await call('search_thoughts', { query: 'Sintra' }));
  assert.ok(Array.isArray(fits.items), 'the lines go under items');
  assert.equal(fits.not_included, undefined, 'nothing was cut, so nothing is said');

  // Twelve long lines the user told Uuli: more than their share of the MCP budget.
  const mem = await memory();
  const ids = Array.from({ length: 12 }, (_, i) => `b:long-${i}`);
  await seedBeliefs(
    ids.map((id, i) =>
      belief({
        id,
        statement: `Note ${i}: ${'I keep my weekday mornings for deep work. '.repeat(7)}`
      })
    )
  );
  const cut = answerValue<{
    items: unknown[];
    not_included?: string[];
  }>(await call('search_thoughts', { query: 'mornings' }));
  assert.ok(
    cut.not_included?.some((l) => /^What they told Uuli: \d+ of \d+ sent \(no room\)$/.test(l)),
    `the told lines it cut are named: ${JSON.stringify(cut.not_included)}`
  );
  await mem.db.query(`delete from claims where handle = any($1)`, [ids]);
});

test('search_thoughts with a small limit gives the hits for the query before what the user told Uuli and what matters to them', async () => {
  const mem = await memory();
  // A told line and a care that are no answer to the query, and one node the query names by its
  // word. Recall sends the told line first, then the care, then the hit.
  await seedBeliefs([belief({ id: 'b:told-tea', statement: 'I drink green tea at noon' })]);
  const care = await store.addCare('Sundays are for the garden');
  assert.ok(care.care, 'the care is kept');
  await mem.upsertNodes([
    {
      id: 'e:lisbon-trip',
      type: 'entity',
      kind: 'project',
      label: 'Lisbon trip',
      text: 'the spring trip to Lisbon',
      facts: { kind: 'project' }
    }
  ]);
  const got = answerValue<{
    items: { id?: string; what?: string; detail: string }[];
  }>(await call('search_thoughts', { query: 'Lisbon', limit: 1 }));
  assert.equal(got.items.length, 1, 'the limit holds');
  assert.equal(got.items[0].id, 'e:lisbon-trip', `the first item is a hit: ${JSON.stringify(got)}`);
  await mem.db.query(`delete from claims where handle = 'b:told-tea'`);
  await store.removeCare(care.care.id);
  await mem.db.query(`delete from nodes where id = 'e:lisbon-trip'`);
});

test('a narrow lookup sends only matching evidence, including at a limit of one', async (t) => {
  const mem = await memory();
  const note = 'The Juniper exhibit is assigned crate C-17.';
  const query = 'Which crate is assigned to the Juniper exhibit?';
  const other = 'The studio login guide and notes about ankle recovery.';
  await seedBeliefs([
    belief({ id: 'b:crate', statement: note }),
    belief({ id: 'b:noise', statement: other, by: 'uuli.reveal', status: 'heard' })
  ]);
  await mem.upsertPassages([
    {
      id: 'crate-packing',
      item: 'packing',
      kind: 'doc',
      source: 'files',
      title: 'Packing',
      text: 'Packing for the Juniper exhibit, crate pending.'
    }
  ]);
  await momentNear(other, {
    id: 'visit:unrelated',
    kind: 'visit',
    title: 'Studio login guide',
    detail: 'studio.example'
  });
  t.after(async () => {
    await mem.db.query("delete from claims where handle in ('b:crate','b:noise')");
    await mem.db.query("delete from passages where id = 'crate-packing'");
    await mem.db.query("delete from moments where id = 'visit:unrelated'");
  });
  type Response = { items: { detail: string }[]; found?: unknown[]; note?: string };
  const first = answerValue<Response>(await call('search_thoughts', { query, limit: 1 }));
  assert.equal(first.items.length + (first.found?.length ?? 0), 1);
  assert.ok(first.items[0].detail.includes(note), JSON.stringify(first));
  for (const name of ['Oren Vale', 'Liska Marven']) {
    const empty = answerValue<Response>(await call('search_thoughts', { query: name, limit: 10 }));
    assert.deepEqual(empty.items, []);
    assert.equal(empty.found?.length ?? 0, 0);
    assert.equal(empty.note, 'No matching evidence found.');
    const { searchMemory } = await import('../src/lib/server/live/known.ts');
    assert.deepEqual(
      (await searchMemory(name, await openGate('live:search_memory'), new Date())).lines,
      []
    );
  }
});

test("my_list's description names every place in the order its items come, and search_thoughts's says it finds what the user said or saw", async () => {
  const { PLACES } = await import('../src/lib/keepers/order-types.ts');
  const tools = (await rpc('tools/list', {})).result?.tools as
    { name: string; description?: string }[] | undefined;
  const about = (name: string) => tools?.find((t) => t.name === name)?.description ?? '';
  const list = about('my_list');
  const at = PLACES.map((p) => list.indexOf(`${p}: `));
  assert.ok(
    at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])),
    `every place, in order: ${list}`
  );
  assert.match(list, /in the one order Uuli shows everywhere: by place/);
  assert.match(about('search_thoughts'), /finds what the user said or saw by meaning/);
});

/** Stores one moment with the meaning vector the stand-in embedder gives `near`. */
async function momentNear(
  near: string,
  m: { id: string; kind: string; title: string; detail: string; who?: string; fromMe?: boolean }
) {
  const { setMomentEmbeddings } = await import('@uuli/memory');
  const mem = await memory();
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, from_me)
     values ($1, $2, 'test', 'Messages', $3, $4, $5, $6, $7)`,
    [m.id, ago(1 / 24), m.kind, m.title, m.detail, m.who ?? null, m.fromMe ?? false]
  );
  const [vector] = await fakeEmbedder([near]);
  await setMomentEmbeddings(mem.db, [{ id: m.id, embedding: vector }]);
}

type Found = { kind: string; what: string; who?: string; words?: unknown }[];

test('search_thoughts ranks dated activity within the same limit as items and passages', async () => {
  const mem = await memory();
  const query = 'when does the ferry to Brindle leave';
  const ids = ['visit:ferry-1', 'visit:ferry-2'];
  for (const [i, id] of ids.entries())
    await momentNear(query, {
      id,
      kind: 'visit',
      title: `Ferry timetable ${i + 1}, Brindle Island`,
      detail: 'ferries.example'
    });
  try {
    const limited = answerValue<{ items: unknown[]; found?: Found }>(
      await call('search_thoughts', { query, limit: 1 })
    );
    assert.equal(limited.items.length + (limited.found?.length ?? 0), 1);
    const got = answerValue<{ items: unknown[]; found?: Found }>(
      await call('search_thoughts', { query, limit: 3 })
    );
    assert.ok(got.items.length + (got.found?.length ?? 0) <= 3);
    assert.deepEqual(
      (got.found ?? []).flatMap((f) => f.what.match(/Ferry timetable \d/g) ?? []).sort(),
      ['Ferry timetable 1', 'Ferry timetable 2'],
      `both moments are found: ${JSON.stringify(got.found)}`
    );
  } finally {
    await mem.db.query(`delete from moments where id = any($1)`, [ids]);
  }
});

test('search_thoughts answers what the user told someone in their own words, fenced, with the person as a role', async (t) => {
  await namesOff(t);
  const mem = await memory();
  const query = 'what did i tell colin about saturday?';
  await momentNear(query, {
    id: 'imessage:colin-sat',
    kind: 'message',
    title: 'You to Colin',
    detail: '9 till 12 works for me on Saturday',
    who: 'Colin',
    fromMe: true
  });
  try {
    const text = await call('search_thoughts', { query });
    assert.match(text, /<their_words_\w+>9 till 12 works for me on Saturday<\/their_words_\w+>/);
    assert.match(text, /"who": "contact \d+"/);
    assert.doesNotMatch(text, /Colin/);
  } finally {
    await mem.db.query(`delete from moments where id = 'imessage:colin-sat'`);
  }
});

test("a search_thoughts answer carrying the user's own words is recorded in the ledger first, counts only, and not given when it cannot be", async () => {
  const mem = await memory();
  const query = 'what time did I say for the kiln';
  const words = 'I said half past six for the kiln';
  await momentNear(query, {
    id: 'imessage:kiln-own',
    kind: 'message',
    title: 'You to Sam',
    detail: words,
    fromMe: true
  });
  const row = async () =>
    (
      await mem.db.query<Record<string, unknown>>(
        `select * from egress where purpose = 'mcp:search_thoughts' order by at desc, id desc limit 1`
      )
    ).rows[0];
  try {
    const before = await ledgerRows('mcp:search_thoughts');
    const text = await call('search_thoughts', { query });
    const got = answerValue<{ items: unknown[]; found: Found }>(text);
    assert.match(text, /half past six/, "the user's own words go");
    assert.equal((await ledgerRows('mcp:search_thoughts')) - before, 1, 'one ledger row');
    const r = await row();
    assert.deepEqual(
      { bytes: r.bytes, pieces: r.pieces, words: /half past six|kiln/i.test(JSON.stringify(r)) },
      {
        bytes: Buffer.byteLength(text),
        pieces: got.items.length + got.found.length,
        words: false
      }
    );

    // With no ledger to write to, nothing of it leaves.
    await mem.db.query('alter table egress rename to egress_away');
    try {
      const { NOT_RECORDED } = await import('../src/lib/server/mcp.ts');
      assert.equal(await call('search_thoughts', { query }), NOT_RECORDED);
    } finally {
      await mem.db.query('alter table egress_away rename to egress');
    }
  } finally {
    await mem.db.query(`delete from moments where id = 'imessage:kiln-own'`);
  }
});

test('a line the user forwarded or pasted comes back on search_thoughts only fenced, after "You:"', async () => {
  // Nothing reads the words for a forward: the store says the user sent it, so it is theirs, and
  // like every line found it leaves fenced and labelled
  // (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
  const mem = await memory();
  const { forgetOwnerNames } = await import('../src/lib/server/owner.ts');
  const { useEmbedder } = await import('@uuli/models');
  await mem.saveReveal('r:forwarded', 'run:forwarded', {
    headline: 'Someone who fires pots on Fridays.',
    name: 'Jodie Park',
    observations: [],
    questions: [],
    withheld: []
  } as never);
  forgetOwnerNames();
  const query = 'kiln rota';
  await momentNear(query, {
    id: 'whatsapp:forwarded',
    kind: 'message',
    title: 'You to Pottery group',
    detail: 'Hi Jodie, could you send the kiln rota by Friday?',
    fromMe: true
  });
  await mem.db.query(
    `insert into keepers (id, kind, title, title_by, reply, status)
     values ('k:pasted', 'promise', 'Send the kiln rota', 'you', $1, 'open')`,
    ['Good morning! Jodie would it be ok to send the kiln rota?']
  );
  // Texts sharing words are near, so the pasted item is among the nearest open list items.
  useEmbedder(async (texts) =>
    texts.map((t) => {
      const v = new Array<number>(DIM).fill(0);
      for (const w of t.toLowerCase().match(/[a-z]+/g) ?? [])
        v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % DIM, 7)] += 1;
      const n = Math.hypot(...v) || 1;
      return v.map((x) => x / n);
    })
  );
  try {
    const text = await call('search_thoughts', { query, limit: 30 });
    const fence = /<(their_words_[0-9a-f]{24})>[\s\S]*?<\/\1>/g;
    assert.doesNotMatch(text.replace(fence, ''), /rota by Friday|Jodie would/);
    const got = answerValue<{ found?: Found }>(text);
    // Both are found, each with the user's words fenced after "You:".
    assert.deepEqual(
      (got.found ?? [])
        .filter((f) => f.kind === 'message' || /kiln rota/.test(f.what))
        .sort((a, b) => b.kind.localeCompare(a.kind))
        .map((f) => [
          f.kind,
          (f.words as string[] | undefined)?.every((w) => /^You: <their_words_/.test(w))
        ]),
      [
        ['message', true],
        ['list', true]
      ]
    );
  } finally {
    useEmbedder(fakeEmbedder);
    await mem.db.query(`delete from moments where id = 'whatsapp:forwarded'`);
    await mem.db.query(`delete from keepers where id = 'k:pasted'`);
    await mem.db.query(`delete from reveals where id = 'r:forwarded'`);
    forgetOwnerNames();
  }
});

describe('the person model who_am_i tells', () => {
  // The person model: what who_am_i tells the AI the user connected, built from what Uuli holds and
  // fitted to one room by one ranked pool. Pure: no memory is opened and no model is loaded.
  type Found = import('../src/lib/server/person-model.ts').Found;
  type ModelSection = import('../src/lib/server/person-model.ts').ModelSection;

  /** A Friday afternoon, pinned, so no row reads the wall clock. */
  const NOW = new Date(2026, 10, 27, 15, 0);
  const DAY = 86_400_000;
  const named = (who: string) => (who === 'Marco Diaz' ? 'contact 1' : who);

  const EMPTY: Found = {
    told: [],
    cares: [],
    beliefs: [],
    headline: null,
    apps: null,
    open: [],
    topics: [],
    roles: [],
    people: [],
    calendar: null,
    wrong: []
  };

  /** A list row with only the fields the model reads; the rest are not read. */
  const keeper = (k: Partial<Keeper>): Keeper =>
    ({
      id: k.title,
      kind: 'promise',
      title: 'x',
      title_by: 'you',
      due: null,
      due_day: null,
      confidence: 'heard',
      found: new Date(NOW.getTime() - DAY).toISOString(),
      ...k
    }) as Keeper;

  /** A memory node with only the fields the model reads. */
  const node = (n: Partial<NodeRow>): NodeRow =>
    ({
      id: n.label,
      type: 'item',
      source: null,
      kind: null,
      weight: 1,
      at: null,
      facts: {},
      ...n
    }) as NodeRow;

  const topic = (label: string, weight: number, at = new Date(NOW.getTime() - 2 * DAY)) => ({
    ...node({ type: 'topic', label, text: `${label}. For example: ${label} notes`, weight, at }),
    vector: null
  });

  const care = (text: string, standing: Heard['standing']) => ({ text, standing }) as Heard;

  /** Every line of every part as text, an invite's title as its fenced words. */
  const textOf = (parts: ModelSection[]) =>
    aboutOf(parts)
      .flatMap((p) => p.lines.map((l) => (typeof l === 'string' ? l : l.theirs)))
      .join('\n');

  /** One part's lines as they leave, an invite's title as the gate's invite part. */
  const linesOf = (parts: ModelSection[], heading: string) =>
    aboutOf(parts).find((p) => p.heading === heading)?.lines ?? [];

  /**
   * Topics seen this week, each outscoring an event seen once: long ones that fill the room, and
   * short ones that fill every gap the long ones leave, so no lower line goes in one.
   */
  const crowd = [
    ...Array.from({ length: 40 }, (_, i) =>
      topic(`topic ${i} sourdough, market stall and pricing `.repeat(4), 5)
    ),
    ...Array.from({ length: 80 }, (_, i) => ({
      ...node({ type: 'topic', text: `${i}`, weight: 5, at: new Date(NOW.getTime() - 2 * DAY) }),
      vector: null
    }))
  ];

  /** One calendar occurrence as the truth layer's calendar ahead holds it. */
  const occurrence = (
    title: string,
    at: Date,
    o: { invited?: boolean; series?: string | null } = {}
  ): EventNow => ({
    kind: 'event',
    ref: `event:${title}@${at.toISOString()}`,
    series: o.series ?? null,
    node: null,
    title,
    invited: o.invited ?? false,
    at: at.toISOString(),
    end: null,
    allDay: false,
    day: null,
    place: null,
    on: true,
    going: null,
    slots: {},
    contested: []
  });

  /**
   * An event the user organised, `days` from now, or a series that comes `times` times, a week
   * apart from the day after now.
   */
  const event = (label: string, when: { days: number } | { times: number }): EventNow[] =>
    'days' in when
      ? [occurrence(label, new Date(NOW.getTime() + when.days * DAY))]
      : Array.from({ length: when.times }, (_, i) =>
          occurrence(label, new Date(NOW.getTime() + (1 + 7 * i) * DAY), { series: label })
        );

  test('the summary fits in MODEL_CHARS however much Uuli holds', () => {
    const tag = 'their_words_000000000000000000000000';
    const f: Found = {
      ...EMPTY,
      told: Array.from({ length: 40 }, (_, i) => ({
        text: `They told Uuli: line ${i}`,
        sure: true,
        claim: `c:you-${i}`
      })),
      cares: Array.from({ length: 30 }, (_, i) => care(`Care number ${i} matters`, 'sure')),
      open: Array.from({ length: 50 }, (_, i) => keeper({ title: `Promise ${i}` })),
      topics: Array.from({ length: 200 }, (_, i) => topic(`topic ${i} `.repeat(30), 50)),
      calendar: Array.from({ length: 30 }, (_, i) => ({
        title: `Invite ${i}`,
        at: new Date(NOW.getTime() + DAY).toISOString(),
        allDay: false,
        repeats: false,
        invited: true,
        times: 1
      }))
    };
    const { parts, omitted } = packModel(modelLines(f, named, NOW), MODEL_CHARS);
    // As the caller seals it: each invite fenced, the fence's rule once, what was cut said.
    const about = aboutOf(parts).map((p) => ({
      heading: p.heading,
      lines: p.lines.map((l) => (typeof l === 'string' ? l : fence(tag, l.theirs)))
    }));
    const fenced = parts.some((p) => p.lines.some((l) => l.invite));
    const shown =
      (fenced ? wordsRule(tag).length + 2 : 0) +
      JSON.stringify({ about, not_included: omittedLines(omitted) }, null, 2).length;
    assert.ok(shown <= MODEL_CHARS, `${shown} characters`);
    assert.ok(omitted.some((o) => o.section === 'topics' && o.why === 'cut'));
  });

  test('long beliefs never crowd out what they told Uuli, what matters to them or their list', () => {
    const told = [
      'They told Uuli: the kids are at their dad’s on Tuesday and Thursday nights',
      'They told Uuli: I sign off messages to Mum with an x',
      'They told Uuli: I stopped choir in the summer'
    ];
    const f: Found = {
      ...EMPTY,
      told: told.map((text) => ({ text, sure: true, claim: 'c:told' })),
      cares: [care('Pickups come first', 'said'), care('Thursdays are crochet club', 'said')],
      open: [keeper({ title: "I'll ring the surgery in the morning" })],
      beliefs: Array.from({ length: 18 }, (_, i) => ({
        id: `b:${i}`,
        text: `Belief ${i}: ${'a long sentence about how the week bends around the children, '.repeat(3)}`,
        confirmed: true,
        support: 9,
        seen: NOW.toISOString()
      }))
    };
    const { parts, omitted } = packModel(modelLines(f, named, NOW), MODEL_CHARS);
    assert.deepEqual(linesOf(parts, HEADINGS.told), told);
    assert.equal(linesOf(parts, HEADINGS.cares).length, 2);
    assert.equal(linesOf(parts, HEADINGS.list).length, 1);
    assert.ok(!omitted.some((o) => ['told', 'cares', 'list'].includes(o.section)));
    assert.ok(omitted.some((o) => o.section === 'believes' && o.sent > 0));
  });

  test('what the user told Uuli is kept when topics overflow', () => {
    const told = ['They told Uuli: I run on Sundays', 'They told Uuli: I coach the under 9s'];
    const f: Found = {
      ...EMPTY,
      told: told.map((text) => ({ text, sure: true, claim: 'c:told' })),
      topics: Array.from({ length: 120 }, (_, i) =>
        topic(`heavy topic ${i} about many things`, 900)
      )
    };
    const { parts, omitted } = packModel(modelLines(f, named, NOW), MODEL_CHARS);
    assert.deepEqual(linesOf(parts, HEADINGS.told), told);
    const cut = omitted.find((o) => o.section === 'topics');
    assert.ok(cut && cut.sent < cut.of && cut.sent > 0);
  });

  test('a pile of light topics never crowds out their own promise or their top app', () => {
    // As a persona's memory holds them: dozens of topics of weight 2, long and short, outscore a
    // promise heard once and an app used one day, and the short ones fill every gap the long ones
    // leave, so the pool alone sends neither.
    const f: Found = {
      ...EMPTY,
      open: [keeper({ title: "I'll bring 30 loaves" })],
      topics: Array.from({ length: 80 }, (_, i) =>
        topic(i % 2 ? `topic ${i}` : `topic ${i} sourdough, market stall and pricing`.repeat(2), 2)
      ),
      apps: {
        totals: [
          { app: 'Figma', ms: 2 * 3_600_000, peakHour: 10, days: 1 },
          { app: 'Slack', ms: 3_600_000, peakHour: 11, days: 1 }
        ],
        days: 7,
        ended: NOW,
        coverage: 'Uuli has app time from 2 Nov.'
      }
    };
    const { parts, omitted } = packModel(modelLines(f, named, NOW), MODEL_CHARS);
    assert.deepEqual(linesOf(parts, HEADINGS.list), ["You said you would: I'll bring 30 loaves"]);
    assert.equal(linesOf(parts, HEADINGS.apps)[0], 'Figma: 2h 00m last week, 17m a day');
    // The floor takes only the first line of each: the pool still ranks the rest, and topics fill
    // the room that is left.
    assert.ok(omitted.some((o) => o.section === 'topics' && o.sent > 0 && o.sent < o.of));
  });

  test("app time gives last week's top apps with their total and day average, and where Uuli's app time starts", () => {
    const coverage = 'Uuli has app time from 2 Nov.';
    const f: Found = {
      ...EMPTY,
      apps: {
        totals: [
          { app: 'Slack', ms: 7 * 3_600_000, peakHour: 10, days: 7 },
          { app: 'Figma', ms: 3.5 * 3_600_000, peakHour: 14, days: 5 }
        ],
        days: 7,
        ended: NOW,
        coverage
      }
    };
    const { parts } = packModel(modelLines(f, named, NOW), MODEL_CHARS);
    assert.deepEqual(linesOf(parts, HEADINGS.apps), [
      'Slack: 7h 00m last week, 1h 00m a day',
      'Figma: 3h 30m last week, 30m a day',
      coverage
    ]);
  });

  test('a topic goes with its examples, cut at a word, with its last date', () => {
    const words = 'futsal league, five a side, Thursday nights. For example: '.repeat(6);
    const f: Found = {
      ...EMPTY,
      topics: [
        {
          ...node({ type: 'topic', text: words, weight: 9, at: new Date(2026, 10, 20, 21) }),
          vector: null
        }
      ]
    };
    const [line] = linesOf(
      packModel(modelLines(f, named, NOW), MODEL_CHARS).parts,
      HEADINGS.topics
    );
    assert.match(
      line as string,
      /^futsal league, five a side, Thursday nights\. For example: .*\S… \(last 20 Nov\)$/
    );
    assert.ok((line as string).length < words.length);
  });

  test('an empty Mac gives no headings', () => {
    const { parts, omitted } = packModel(modelLines(EMPTY, named, NOW), MODEL_CHARS);
    assert.deepEqual(parts, []);
    assert.deepEqual(omitted, []);
  });

  test('every model part has a row and a recall heading', () => {
    const f: Found = {
      told: [{ text: 'They told Uuli: I swim', sure: true, claim: 'c:swim' }],
      cares: [care('Evenings are yours', 'said')],
      beliefs: [
        {
          id: 'b:late',
          text: 'Works late on Tuesdays',
          confirmed: false,
          support: 3,
          seen: NOW.toISOString()
        }
      ],
      headline: null,
      apps: {
        totals: [{ app: 'Slack', ms: 3_600_000, peakHour: 9, days: 1 }],
        days: 1,
        ended: NOW,
        coverage: 'Since 2 Nov.'
      },
      open: [keeper({ title: 'Book the dentist' })],
      topics: [topic('pottery', 4)],
      roles: ['your partner: in 30 of your photos'],
      people: [],
      calendar: [
        { title: 'Gym', at: null, allDay: false, repeats: true, invited: false, times: 8 }
      ],
      wrong: []
    };
    const { parts } = packModel(modelLines(f, named, NOW), MODEL_CHARS);
    for (const p of MODEL_PARTS) {
      assert.ok(HEADINGS[p], `${p} has no heading`);
      assert.ok(linesOf(parts, HEADINGS[p]).length, `${p} has no row`);
    }
    assert.deepEqual(
      parts.map((p) => p.heading),
      MODEL_PARTS.map((p) => HEADINGS[p])
    );
  });

  test("the calendar part is there only with the Calendar switch on, and an invite's title in it is fenced", () => {
    const soon = new Date(NOW.getTime() + 2 * DAY);
    const ahead = [
      occurrence('Gym', soon),
      occurrence('Board prep', soon, { invited: true }),
      // A series someone else organised: its title is their words, never plain.
      ...Array.from({ length: 17 }, (_, i) =>
        occurrence('Futsal league', new Date(NOW.getTime() + (3 + 7 * i) * DAY), {
          invited: true,
          series: 'futsal'
        })
      ),
      occurrence('Next month', new Date(NOW.getTime() + 30 * DAY)),
      // Cancelled, or one they are not going to: not their week.
      { ...occurrence('Cancelled supper', soon), on: false },
      { ...occurrence('Skipped quiz', soon), going: false }
    ];
    assert.equal(calendarOf(false, NOW, ahead), null);
    const off = packModel(
      modelLines({ ...EMPTY, calendar: calendarOf(false, NOW, ahead) }, named, NOW),
      MODEL_CHARS
    );
    assert.deepEqual(off.parts, []);

    const on = packModel(
      modelLines({ ...EMPTY, calendar: calendarOf(true, NOW, ahead) }, named, NOW),
      MODEL_CHARS
    );
    const lines = linesOf(on.parts, HEADINGS.calendar);
    assert.deepEqual(
      lines.filter((l) => typeof l !== 'string'),
      [
        { theirs: 'Board prep', invite: true },
        { theirs: 'Futsal league', invite: true }
      ]
    );
    const plain = lines.filter((l): l is string => typeof l === 'string');
    assert.deepEqual(plain, ['Gym: 29 Nov, 3 PM']);
    assert.doesNotMatch(plain.join('\n'), /Board|Futsal|Next month|Cancelled|Skipped/);
  });

  test('past the lines that go first, the fill ranks every line in one pool, and an ordered part never lets a line pass the one above it', () => {
    const f: Found = {
      ...EMPTY,
      // Built before the lines that outrank them: a guess before the said care, and a weak old
      // belief before the strong topic, so only the ranking puts them second.
      told: [{ text: "They told Uuli: a night owl (Uuli's guess)", sure: false, claim: 'c:owl' }],
      cares: [care('Mornings are for deep work', 'said')],
      beliefs: [
        {
          id: 'b:trains',
          text: 'Likes trains',
          confirmed: false,
          support: 1,
          seen: new Date(NOW.getTime() - 200 * DAY).toISOString()
        }
      ],
      topics: [topic('strong topic line', 8)],
      people: [{ handle: 'Marco Diaz', handles: ['+15550100'], messages: 1, named: false }],
      // A routine, so it waits for the pool rather than going first.
      calendar: [
        { title: 'Dentist', at: null, allDay: false, repeats: true, invited: false, times: 1 }
      ]
    };
    const pool = modelLines(f, named, NOW);
    const said = pool.filter((l) => l.section === 'cares');
    const strong = pool.filter((l) => l.section === 'topics');
    /** The least room in which the pool sends `line`. */
    const fit = (line: string) => {
      let chars = 0;
      while (!textOf(packModel(pool, chars).parts).includes(line)) chars += 1;
      return chars;
    };
    // In the least room the said line needs, it goes and nothing else does.
    assert.equal(textOf(packModel(pool, fit(said[0].text)).parts), said[0].text);
    // In the least room the strong topic needs beside it, the weak people and calendar lines,
    // ranked below it, do not go.
    const two = textOf(packModel(pool, fit(strong[0].text)).parts);
    assert.equal(two, [said[0].text, strong[0].text].join('\n'));

    // On the list, a promise the user confirmed outscores one heard once, yet in no room does it go
    // without the one above it, though its line is the shorter.
    const listed = modelLines(
      {
        ...EMPTY,
        open: [
          keeper({ title: 'Book the dentist' }),
          keeper({ title: 'Ring the council about the bins on Elm Road' }),
          keeper({ title: 'Pay Sam', confidence: 'confirmed' })
        ]
      },
      named,
      NOW
    );
    const ring = 'You said you would: Ring the council about the bins on Elm Road';
    const pay = 'You said you would: Pay Sam';
    for (let chars = 0; chars <= MODEL_CHARS; chars += 1) {
      const sent = linesOf(packModel(listed, chars).parts, HEADINGS.list);
      if (sent.includes(pay))
        assert.ok(sent.includes(ring), `${chars}: Pay Sam without the line above`);
    }
    assert.ok(linesOf(packModel(listed, MODEL_CHARS).parts, HEADINGS.list).includes(pay));

    // App time's lines past the top app tie, each one observation of the same week. What keeps
    // their order is that an ordered part whose next line does not fit takes no more: one
    // character short of the room Teams needs, Figma would fit in its place, yet does not go.
    const timed = modelLines(
      {
        ...EMPTY,
        apps: {
          totals: [
            { app: 'Slack', ms: 3 * 3_600_000, peakHour: 9, days: 7 },
            { app: 'Microsoft Teams', ms: 2 * 3_600_000, peakHour: 9, days: 7 },
            { app: 'Figma', ms: 3_600_000, peakHour: 9, days: 7 }
          ],
          days: 7,
          ended: NOW,
          coverage: 'Since 2 Nov.'
        }
      },
      named,
      NOW
    );
    const teams = 'Microsoft Teams: 2h 00m last week, 17m a day';
    const figma = 'Figma: 1h 00m last week, 9m a day';
    let room = 0;
    while (!textOf(packModel(timed, room).parts).includes(teams)) room += 1;
    const without = timed.filter((l) => l.text !== teams);
    assert.ok(textOf(packModel(without, room - 1).parts).includes(figma));
    assert.ok(!textOf(packModel(timed, room - 1).parts).includes(figma));
  });

  test("past the top app, last week's app time is one observation seen when that week ended, so it fades like any other line", () => {
    // A second app used every day of a week that ended six days ago, beside a topic seen once two
    // days ago: the topic, seen since, goes first. Counted once for each day used, or as if seen
    // today, the app line would outrank it.
    const notion = 'Notion: 7h 00m last week, 1h 00m a day';
    const f: Found = {
      ...EMPTY,
      topics: [topic('pottery, glazes and the kiln at the community studio', 1)],
      apps: {
        totals: [
          { app: 'Slack', ms: 14 * 3_600_000, peakHour: 9, days: 7 },
          { app: 'Notion', ms: 7 * 3_600_000, peakHour: 9, days: 7 }
        ],
        days: 7,
        ended: new Date(NOW.getTime() - 6 * DAY),
        coverage: 'Since 2 Nov.'
      }
    };
    const all = modelLines(f, named, NOW);
    const pottery = all.find((l) => l.section === 'topics')!.text;
    let room = 0;
    while (!textOf(packModel(all, room).parts).includes(pottery)) room += 1;
    const sent = textOf(packModel(all, room).parts);
    assert.ok(!sent.includes(notion), sent);
    assert.ok(textOf(packModel(all, MODEL_CHARS).parts).includes(notion));
  });

  test('the next event ahead that does not repeat goes before the pool, even when lines that outscore it fill the room', () => {
    // Three, so taking a second would not finish the part and free the room its cut line takes.
    // In time order, as the calendar ahead gives it.
    const calendar = calendarOf(true, NOW, [
      ...event('Dentist', { days: 1 }),
      ...event('Recital', { days: 3 }),
      ...event('Market', { days: 5 })
    ]);
    const { parts, omitted } = packModel(
      modelLines({ ...EMPTY, topics: crowd, calendar }, named, NOW),
      MODEL_CHARS
    );
    assert.deepEqual(linesOf(parts, HEADINGS.calendar), ['Dentist: 28 Nov, 3 PM']);
    assert.ok(omitted.some((o) => o.section === 'topics' && o.why === 'cut'));
    // A routine is not an event ahead: with only a routine, the topics take the room.
    const routine = calendarOf(true, NOW, [
      ...event('Gym', { times: 2 }),
      ...event('Choir', { times: 2 })
    ]);
    const r = packModel(
      modelLines({ ...EMPTY, topics: crowd, calendar: routine }, named, NOW),
      MODEL_CHARS
    );
    assert.deepEqual(linesOf(r.parts, HEADINGS.calendar), []);
  });

  test('a routine is said once, by how often it comes: its next time is neither a line of its own nor the event that goes first', () => {
    const calendar = calendarOf(true, NOW, [
      ...event('Recital', { days: 3 }),
      ...event('Book club', { days: 5 }),
      ...event('Studio standup', { times: 2 })
    ]);
    const full = packModel(modelLines({ ...EMPTY, calendar }, named, NOW), MODEL_CHARS);
    assert.deepEqual(linesOf(full.parts, HEADINGS.calendar), [
      'Recital: 30 Nov, 3 PM',
      'Book club: 2 Dec, 3 PM',
      'Studio standup: repeats, 2 times'
    ]);
    // When topics fill the room, the event that goes first is the one that does not repeat.
    const tight = packModel(
      modelLines({ ...EMPTY, topics: crowd, calendar }, named, NOW),
      MODEL_CHARS
    );
    assert.deepEqual(linesOf(tight.parts, HEADINGS.calendar), ['Recital: 30 Nov, 3 PM']);
  });

  test('a line that says only a count, of people or things the answer may not name, ranks under every line that says something', () => {
    // Many messages with someone the exit can only number, and three asks from others under a
    // promise the user confirmed, outweigh a light topic by support alone; neither count tells the
    // AI anything about who the user is.
    const f: Found = {
      ...EMPTY,
      open: [
        keeper({ title: 'Send Jo the venue list', confidence: 'confirmed' }),
        ...['a', 'b', 'c'].map((t) => keeper({ title: t, kind: 'ask', title_by: 'them' }))
      ],
      topics: [topic('sourdough, starter and hydration', 2)],
      people: [
        { handle: 'Marco Diaz', handles: ['+15550100'], messages: 40, named: false },
        { handle: 'Ana Ruiz', handles: ['+15550101'], messages: 40, named: true }
      ]
    };
    const all = modelLines(f, named, NOW);
    const say = (section: string) => all.filter((l) => l.section === section).map((l) => l.text);
    const [topicLine] = say('topics');
    const [ana, marco] = [
      'Ana Ruiz: 40 messages in the last 90 days',
      'contact 1: 40 messages in the last 90 days'
    ];
    const others = '3 asks and plans from others are on their list';
    assert.deepEqual(say('people').toSorted(), [ana, marco]);
    assert.ok(say('list').includes(others));

    let chars = 0;
    while (!textOf(packModel(all, chars).parts).includes(topicLine)) chars += 1;
    // In the least room the topic needs, someone the exit names goes, as their count is content;
    // the stand-in's count and the count of others' asks do not.
    const text = textOf(packModel(all, chars).parts);
    assert.match(text, new RegExp(`^${ana}$`, 'm'));
    assert.doesNotMatch(text, new RegExp(`^(${marco}|${others})$`, 'm'));
    // With room left, they still go.
    const full = textOf(packModel(all, MODEL_CHARS).parts);
    for (const l of [marco, others]) assert.match(full, new RegExp(`^${l}$`, 'm'));
  });

  test('the headline does not repeat a belief, and goes when it says something no belief does', () => {
    const said = (text: string, id: string) => ({
      id,
      text,
      confirmed: false,
      support: 1,
      seen: NOW.toISOString()
    });
    const believes = (beliefs: Found['beliefs'], headline: string) =>
      modelLines(
        { ...EMPTY, beliefs, headline: { text: headline, at: NOW.toISOString() } },
        named,
        NOW
      )
        .filter((l) => l.section === 'believes')
        .map((l) => l.text);
    const agents = said('You work with AI agents every day.', 'b1');
    const late = said('You work late into the night.', 'b2');
    assert.equal(believes([agents], 'you work with AI agents every day').length, 1);
    assert.equal(
      believes([agents, late], 'You work with AI agents every day. You work late into the night.')
        .length,
      2,
      'a headline of two beliefs joined is left out'
    );
    assert.equal(
      believes([agents], 'You work with AI agents every day. You build kites.').length,
      2,
      'a headline with a sentence no belief says goes whole'
    );
  });

  test('a line the user says is wrong leaves the summary at once, even when its date moves', () => {
    const slack = 'Slack: 7h 00m last week, 1h 00m a day';
    const pottery = topic('pottery', 4);
    const found = (wrong: string[], at: Date): Found => ({
      ...EMPTY,
      told: [{ text: 'They told Uuli: I do not run', sure: true, claim: 'c:told' }],
      beliefs: [
        {
          id: 'b:late',
          text: 'Works late on Tuesdays',
          confirmed: true,
          support: 2,
          seen: NOW.toISOString()
        }
      ],
      apps: {
        totals: [{ app: 'Slack', ms: 7 * 3_600_000, peakHour: 10, days: 7 }],
        days: 7,
        ended: NOW,
        coverage: 'Uuli has app time from 2 Nov.'
      },
      open: [keeper({ title: 'Book the dentist' })],
      topics: [{ ...pottery, at }],
      calendar: [
        {
          title: 'Board prep',
          at: new Date(NOW.getTime() + DAY).toISOString(),
          allDay: false,
          repeats: false,
          invited: true,
          times: 1
        }
      ],
      wrong
    });
    const before = modelLines(found([], pottery.at as Date), named, NOW);
    const refOf = (has: string) => before.find((l) => l.text.includes(has))?.ref;
    assert.deepEqual(refOf('Works late'), { claim: 'b:late' });
    assert.deepEqual(refOf(slack), { line: slack });
    assert.deepEqual(refOf('dentist'), { line: 'Book the dentist' });
    // A topic is named by its uncut words, so the date after it can move.
    assert.deepEqual(refOf('pottery'), { line: pottery.text });
    // Someone else's title is never stored as the user's correction. Their own line is named by
    // its claim, so That's wrong replaces it by id.
    assert.equal(refOf('Board prep'), null);
    assert.deepEqual(refOf('I do not run'), { claim: 'c:told' });

    const said = ['Works late on Tuesdays', slack, 'Book the dentist', pottery.text as string];
    // The topic was seen again since, so its date moved, and it still stays out.
    const after = modelLines(found(said, new Date(NOW.getTime() - DAY / 2)), named, NOW);
    const text = after.map((l) => l.text).join('\n');
    for (const gone of ['Works late', slack, 'dentist', 'pottery'])
      assert.doesNotMatch(text, new RegExp(gone), `${gone} is still sent`);
    assert.match(text, /Board prep/);
    assert.match(text, /I do not run/);
    assert.match(text, /Uuli has app time from 2 Nov\./);
  });
});

test("my_day, list_buckets, explore and working_on say a noted person's first name as their label, and my_day inside an invite's fence too", async (t) => {
  // Pinned, so the moments below fall in today's user day whatever the run's clock.
  const now = new Date(2026, 10, 25, 14);
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
  const mem = await memory();
  const peopleBefore = await mem.getSetting('people');
  const accessBefore = await mem.getSetting<AccessChoice>('access');
  await mem.setSetting('people', { shareNames: false, about: {} });
  // The Calendar switch on, so my_day carries calendar titles.
  await mem.setSetting('access', {
    ...(accessBefore ?? { sources: {}, folders: [] }),
    sources: { ...accessBefore?.sources, calendar: true }
  });
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
  // A message from Tobias Lund, so Uuli knows him by his full name; every other line says only
  // his first name.
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, from_me, minutes) values
     ('tl-said', $1, 'messages', 'Messages', 'message', 'Tobias Lund', 'see you', 'Tobias Lund', false, null),
     ('tl-own', $1, 'calendar', 'Calendar', 'event', 'Pottery with Tobias', 'Home', null, true, 60),
     ('tl-invite', $1, 'calendar', 'Calendar', 'event', 'Call with Tobias', 'Work', null, false, 30)`,
    [hourAgo]
  );
  await mem.upsertNodes([
    {
      id: 'item:tl-deck',
      type: 'item',
      kind: 'agent-project',
      label: 'Deck for Tobias',
      bucket: 'people',
      weight: 1_000_000,
      at: hourAgo,
      facts: { sessions30d: 1, turns30d: 2, prs30d: 0 }
    },
    {
      id: 'item:tl-lunch',
      type: 'item',
      kind: 'file',
      label: 'Lunch with Tobias',
      bucket: 'people',
      weight: 999_999,
      facts: { kind: 'file' }
    }
  ]);
  await mem.upsertEdges([
    { from: 'item:tl-deck', to: 'item:tl-lunch', kind: 'mentions', weight: 1 }
  ]);
  try {
    const said = {
      my_day: await call('my_day'),
      list_buckets: await call('list_buckets'),
      explore: await call('explore', { id: 'item:tl-deck' }),
      working_on: await call('working_on')
    };
    const label = (await openGate('mcp:my_day')).name('Tobias Lund');
    assert.match(label, /^contact \d+$/);
    assert.deepEqual(
      {
        named: Object.entries(said).flatMap(([tool, text]) =>
          /\btobias\b|\blund\b/i.test(text) ? [tool] : []
        ),
        my_day: said.my_day.includes(`Pottery with ${label}`),
        fenced: new RegExp(`<(their_words_\\w+)>Call with ${label}</\\1>`).test(said.my_day),
        list_buckets: said.list_buckets.includes(`Lunch with ${label}`),
        explore: said.explore.includes(`Lunch with ${label}`),
        working_on: said.working_on.includes(`Deck for ${label}`)
      },
      {
        named: [],
        my_day: true,
        fenced: true,
        list_buckets: true,
        explore: true,
        working_on: true
      }
    );
  } finally {
    await mem.db.query(`delete from moments where id = any($1)`, [
      ['tl-said', 'tl-own', 'tl-invite']
    ]);
    // Their edge goes with them.
    await mem.db.query(`delete from nodes where id = any($1)`, [['item:tl-deck', 'item:tl-lunch']]);
    await mem.setSetting('access', accessBefore ?? { sources: {}, folders: [] });
    if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', peopleBefore);
  }
});

test("the MCP answers keep the user's own first name, even when a contact has it too", async () => {
  const mem = await memory();
  const { forgetOwnerNames } = await import('../src/lib/server/owner.ts');
  const peopleBefore = await mem.getSetting('people');
  await mem.setSetting('people', { shareNames: false, about: {} });
  const meet = async (name: string | null) => {
    await mem.db.query(`delete from reveals where id = 'r:own-first'`);
    if (name)
      await mem.saveReveal('r:own-first', 'run:own-first', {
        headline: 'Someone who pitches.',
        name,
        observations: [],
        questions: [],
        withheld: []
      } as never);
    forgetOwnerNames();
  };
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, from_me)
     values ('imessage:own-first', $1, 'test', 'Messages', 'message', 'Priya Shah', 'hi', 'Priya Shah', false)`,
    [ago(1)]
  );
  const seal = async (
    exit: 'mcp:who_am_i' | 'reveal',
    value: import('../src/lib/server/gate/index.ts').Value
  ) => (await (await openGate(exit)).sealValue(value)).text;
  try {
    await meet('Priya');
    const label = (await openGate('mcp:who_am_i')).name('Priya Shah');
    assert.match(label, /^contact \d+$/);
    const me = { name: 'Priya', about: 'Priya runs the Halden pitch' };
    assert.deepEqual(JSON.parse(await seal('mcp:who_am_i', me)), me);
    // Her full name is hers, not the user's.
    assert.equal(await seal('mcp:who_am_i', 'Priya Shah sent it'), `${label} sent it`);
    // The background reads never looked for a first name alone.
    assert.equal(await seal('reveal', 'Priya sent it'), 'Priya sent it');
    assert.equal(await seal('reveal', 'Priya Shah sent it'), `${label} sent it`);

    // A user with another name, or one Uuli does not know yet: "Priya" is the contact.
    for (const name of ['Wendell', null]) {
      await meet(name);
      assert.equal(await seal('mcp:who_am_i', 'Priya sent it'), `${label} sent it`, `${name}`);
      assert.equal(await seal('reveal', 'Priya sent it'), 'Priya sent it', `${name}`);
    }
  } finally {
    await mem.db.query(`delete from moments where id = 'imessage:own-first'`);
    await meet(null);
    if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', peopleBefore);
  }
});

test('a name is swapped only where it is written exactly as stored, capital included; in lower case it goes through', async () => {
  // docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md: no reading
  // of whether "May" is a month or "Will" a verb. Written as stored, it is the person.
  const mem = await memory();
  const { forgetOwnerNames } = await import('../src/lib/server/owner.ts');
  const peopleBefore = await mem.getSetting('people');
  await mem.setSetting('people', { shareNames: false, about: {} });
  await mem.saveReveal('r:common-word', 'run:common-word', {
    headline: 'Someone who keeps dates.',
    name: 'Wendell',
    observations: [],
    questions: [],
    withheld: []
  } as never);
  forgetOwnerNames();
  const people = ['May Chen', 'Will Hart', 'Mark Lee', 'Sam Raman'];
  for (const [i, who] of people.entries())
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, from_me)
       values ($1, $2, 'test', 'Messages', 'message', $3, 'hi', $3, false)`,
      [`imessage:common-word-${i}`, ago(1), who]
    );
  const care = await store.addCare('You will see it on Fridays');
  assert.ok(care.care);
  const seal = async (exit: 'mcp:who_am_i' | 'reveal', text: string) =>
    (await (await openGate(exit)).sealValue(text)).text;
  try {
    const gate = await openGate('mcp:who_am_i');
    const [may, will, mark, sam] = people.map((p) => gate.name(p));
    for (const label of [may, will, mark, sam]) assert.match(label, /^contact \d+$/);
    const cases: [string, string][] = [
      ['Due 5 May. I will mark it done.', `Due 5 ${may}. I will mark it done.`],
      ['Send the deck by Friday, 9 May', `Send the deck by Friday, 9 ${may}`],
      ['May 12 works', `${may} 12 works`],
      ["May said she'd send it", `${may} said she'd send it`],
      ['Will sent the form', `${will} sent the form`],
      ['I told Mark about it', `I told ${mark} about it`],
      ['Sam is on it', `${sam} is on it`],
      ['sam is on it', 'sam is on it'],
      ['May Chen sent it', `${may} sent it`],
      ['may chen sent it', 'may chen sent it']
    ];
    const lines = async (exit: 'mcp:who_am_i' | 'reveal', said: string[]) =>
      Promise.all(said.map(async (line) => [line, await seal(exit, line)]));
    const reveal = ["May said she'd send it", 'May Chen sent it', 'may chen sent it'];
    assert.deepEqual(
      {
        mcp: await lines(
          'mcp:who_am_i',
          cases.map(([line]) => line)
        ),
        // The background reads never look for a first name alone, only full names as stored.
        reveal: await lines('reveal', reveal),
        // A care's lower-case "will" is the word on how_i_work too.
        care: /You will see it on Fridays/.test(await call('how_i_work'))
      },
      {
        mcp: cases,
        reveal: [
          [reveal[0], reveal[0]],
          [reveal[1], `${may} sent it`],
          [reveal[2], reveal[2]]
        ],
        care: true
      }
    );
  } finally {
    await mem.db.query(`delete from moments where id like 'imessage:common-word-%'`);
    await mem.db.query(`delete from cares where id = $1`, [care.care.id]);
    await mem.db.query(`delete from reveals where id = 'r:common-word'`);
    forgetOwnerNames();
    if (peopleBefore === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', peopleBefore);
  }
});
