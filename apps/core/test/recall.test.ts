import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Reveal, UuliEvent } from '@uuli/contract';
import type { NodeInput } from '@uuli/memory';
import type { McpTool } from '../src/lib/server/ai/purposes.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { DIM, axis, ownAxes } from './fake-embed.ts';
import { call } from './mcp-call.ts';
import { citeFor, claimFor, nodesAsCalendar, seedBeliefs, type SeedLine } from './claims-seed.ts';

useThrowawayHome('recall', { scan: true, tmp: true });
import { beforeEach as beforeAiCase } from 'node:test';
beforeAiCase(async () => {
  await (
    await (await import('@uuli/memory')).memory()
  ).mergeSetting('access', { aiReadsText: true });
});

// A stand-in for the embedding model. A test pins a text's vector in `pinned`; any other text
// gets its own direction, past the first ten, which the tests keep for vectors they build.
const pinned = new Map<string, number[]>();
let nextAxis = 10;
const fakeEmbedder = async (texts: string[]) =>
  texts.map((t) => {
    if (!pinned.has(t)) pinned.set(t, axis(nextAxis++));
    return pinned.get(t)!;
  });

const { memory, setMomentEmbeddings } = await import('@uuli/memory');
const { RELEVANT, recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { HEADINGS, NOT_INCLUDED, omittedLines, recallParts, roomOf, sectionOf } =
  await import('../src/lib/server/recall/prompt.ts');
const { SLOT, withTheirWords } = await import('../src/lib/server/watch/context.ts');
const { topicId } = await import('../src/lib/server/truth/findings.ts');
const { formHeadline } = await import('../src/lib/server/truth/formed.ts');
const { partsNotRight } = await import('../src/lib/server/truth/bind.ts');
const { GUESS_MARK } = await import('../src/lib/server/picture/guess.ts');
const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { LEARNED_BY } = await import('../src/lib/server/learned.ts');
const { useEmbedder } = await import('@uuli/models');
const { findLines, findPart, FIND_KEEPERS, FIND_MOMENTS } =
  await import('../src/lib/server/recall/find.ts');
const { foundValue } = await import('../src/lib/server/mcp.ts');
const { forgetOwnerNames } = await import('../src/lib/server/owner.ts');
const { momentVectors } = await import('../src/lib/server/processors/moment-vectors.ts');
const { moments } = await import('../src/lib/server/processors/moments.ts');
const { runProcessors } = await import('../src/lib/server/processors/run.ts');
const { topicText } = await import('../src/lib/server/topics-stage.ts');
before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

// Friday 20 November 2026, 3 pm, local time.
const NOW = new Date(2026, 10, 20, 15, 0);
const DAY_MS = 86_400_000;
const ask = async (question: string, budget: number = RECALL_BUDGET.chat) =>
  recall({ question, purpose: 'chat', budget }, { gate: await openGate('chat'), now: NOW });

function belief(over: Partial<SeedLine> & Pick<SeedLine, 'id' | 'statement'>): SeedLine {
  return {
    about: [],
    kind: 'interest',
    confidence: 'medium',
    status: 'heard',
    evidence: [],
    since: '2026-01-01T00:00:00.000Z',
    lastConfirmed: '2026-11-01T00:00:00.000Z',
    receipts: [],
    by: 'uuli.topics',
    ...over
  };
}

// Runs first, while memory holds only these two nodes, so the evidence is exactly theirs.
test('two things whose labels differ only in case are both recalled, each with its own spelling', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    { id: 'app:figma', type: 'item', kind: 'app', label: 'Figma', text: 'design app', weight: 10 },
    {
      id: 'repo:figma',
      type: 'item',
      kind: 'repo',
      label: 'figma',
      text: 'a repository',
      weight: 1
    }
  ]);
  const r = await ask('open figma');
  assert.deepEqual(
    r.evidence.filter((e) => e.cite.startsWith('node:')).map((e) => e.label),
    ['Figma', 'figma']
  );
});

test('what the user told Uuli comes first, also when the budget fits only two lines', async () => {
  const mem = await memory();
  await seedBeliefs([
    belief({
      id: 'you:band',
      statement: 'I left the band in June',
      kind: 'fact',
      status: 'confirmed',
      yourWords: 'I left the band in June',
      by: 'you',
      lastConfirmed: '2026-11-10T00:00:00.000Z'
    }),
    belief({
      id: 'uuli.reveal:bass',
      statement: 'You play bass every week',
      kind: 'habit',
      status: 'corrected',
      yourWords: 'Not since June',
      by: 'uuli.reveal',
      embedding: axis(3)
    }),
    belief({ id: 'uuli.topics:synths', statement: 'Into synths', embedding: axis(4) })
  ]);
  await mem.upsertNodes([
    { id: 'n:bass-practice', type: 'item', kind: 'file', label: 'Bass practice', text: 'notes' }
  ]);
  // The line they corrected stands as their word, cited by its claim; the claim itself never goes.
  const theirs = [await citeFor('you:band'), await citeFor('uuli.reveal:bass')];

  // The day a chat always carries has a budget of its own and goes first: the rest follows it.
  const notDay = (x: Awaited<ReturnType<typeof ask>>) =>
    x.evidence.filter((e) => e.cite !== 'day' && e.cite !== 'apps');
  const r = await ask('what music do I play');
  assert.deepEqual(
    new Set(
      notDay(r)
        .slice(0, 2)
        .map((e) => e.cite)
    ),
    new Set(theirs)
  );
  assert.ok(notDay(r).length > 2, 'other evidence follows');

  // What they told Uuli fills a budget of its own, never more than the rest's.
  const tight = roomOf(notDay(r)[0]) + roomOf(notDay(r)[1]);
  const two = await ask('what music do I play', tight);
  assert.deepEqual(
    notDay(two)
      .slice(0, 2)
      .map((e) => e.cite),
    notDay(r)
      .slice(0, 2)
      .map((e) => e.cite)
  );
  const refs = two.evidence.flatMap((e) => e.refs ?? []);
  for (const id of ['you:band', 'uuli.reveal:bass'])
    assert.ok(refs.includes(`claim:${claimFor(id)}`), refs.join(', '));

  const [first] = recallParts(r);
  assert.ok(
    typeof first === 'object' && 'heading' in first && 'lines' in first,
    JSON.stringify(first)
  );
  assert.equal(first.heading, HEADINGS.told);
  const said = first.lines.map((l) => (typeof l === 'string' ? l : l.text));
  assert.ok(
    said.some((l) => /^\[?\d*\]? ?They told Uuli \([^)]+\): Not since June$/.test(l)),
    said.join('\n')
  );
  assert.ok(!said.some((l) => l.includes('You play bass every week')), said.join('\n'));
});

test('recall finds by words: an item with no stored vector', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    { id: 'n:halden-deck', type: 'item', kind: 'file', label: 'Halden pitch deck', text: 'slides' }
  ]);
  const r = await ask('where is the halden deck');
  assert.ok(r.evidence.some((e) => e.text.startsWith('Halden pitch deck')));
});

/** Recall for a window a caller gave in typed instants, as a tool's typed days give one. */
const askIn = async (question: string, from: Date, to: Date) =>
  recall(
    {
      question,
      purpose: 'chat',
      budget: RECALL_BUDGET.chat,
      when: { from: from.toISOString(), to: to.toISOString() }
    },
    { gate: await openGate('chat'), now: NOW }
  );

test('recall finds by time: a belief whose span meets the window comes before one that ended a year ago', async () => {
  const mem = await memory();
  const question = 'what was I into last week';
  pinned.set(question, axis(5));
  await seedBeliefs([
    belief({
      id: 'uuli.topics:bouldering',
      statement: 'Into bouldering',
      since: new Date(NOW.getTime() - 9 * DAY_MS).toISOString(),
      embedding: axis(6)
    }),
    // Nearer the question by meaning, so only the window can put it second.
    belief({
      id: 'uuli.topics:chess',
      statement: 'Into chess',
      status: 'ended',
      since: '2024-01-01T00:00:00.000Z',
      until: '2025-11-01T00:00:00.000Z',
      embedding: axis(5)
    })
  ]);
  const cites = (await askIn(question, new Date(NOW.getTime() - 7 * DAY_MS), NOW)).evidence.map(
    (e) => e.cite
  );
  const recent = cites.indexOf(await citeFor('uuli.topics:bouldering'));
  const old = cites.indexOf(await citeFor('uuli.topics:chess'));
  assert.ok(recent >= 0 && old >= 0, cites.join(', '));
  assert.ok(recent < old, cites.join(', '));
});

test('recall finds by time: a topic in the window is sent as its sentence, so a keyword past the three in its label still reaches the AI', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 't:film',
      type: 'topic',
      label: 'film, filmlab, darkroom',
      text: 'film, filmlab, darkroom, hp5, negatives. 6 pages.',
      tokens: ['film', 'filmlab', 'darkroom', 'hp5', 'negatives'],
      facts: { months: JSON.stringify({ '2026-07': 6 }), last: '2026-07-20T15:06:00.000Z' }
    }
  ]);
  const r = await askIn('what was I into then', new Date(2026, 5, 15), new Date(2026, 8, 15));
  const line = r.evidence.find((e) => e.cite === 'topic:t:film');
  assert.equal(line?.text, 'film, filmlab, darkroom, hp5, negatives. 6 pages. (last 2026-07-20)');
});

test('a topic claim whose topic the rules hide now is not sent, and comes back when the rule goes', async () => {
  const mem = await memory();
  const question = 'What am I into lately?';
  pinned.set(question, axis(8));
  const futsal = topicId(['futsal', 'league', 'pdx']);
  await seedBeliefs([
    // Kept under the id its topic's top keywords give, as `formTopics` keeps it.
    belief({
      id: futsal,
      statement: 'Into futsal, league, pdx',
      embedding: axis(8)
    }),
    belief({
      id: topicId(['bake', 'sourdough', 'starter']),
      statement: 'Into sourdough, starter, bake',
      embedding: axis(8)
    })
  ]);
  // Hidden as `applyRules` leaves a topic a never-say rule holds; no rule vector anywhere, so
  // only the topic's hidden flag can keep its claim back.
  await mem.upsertNodes([
    {
      id: 't:futsal',
      type: 'topic',
      label: 'futsal, league, pdx',
      text: 'futsal, league, pdx. 9 pages.',
      tokens: ['futsal', 'league', 'pdx'],
      // The topic its topics pass continued, as `formTopics` keeps it on the node.
      facts: { topic: futsal },
      hidden: true
    }
  ]);
  const into = async () =>
    (await ask(question)).evidence.map((e) => e.text).filter((t) => t.startsWith('Into '));
  const hidden = await into();
  assert.ok(
    hidden.some((t) => t.startsWith('Into sourdough, starter, bake')),
    hidden.join('\n')
  );
  assert.ok(!hidden.some((t) => t.startsWith('Into futsal')), hidden.join('\n'));

  await mem.setHidden([{ id: 't:futsal', hidden: false, category: null }]);
  const shown = await into();
  assert.ok(
    shown.some((t) => t.startsWith('Into sourdough, starter, bake')),
    shown.join('\n')
  );
  assert.ok(
    shown.some((t) => t.startsWith('Into futsal, league, pdx')),
    shown.join('\n')
  );
});

test('recall finds by one hop: what mentions a named thing, and the list items with it', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:tidewick',
      type: 'entity',
      label: 'Tidewick',
      facts: { kind: 'org', aliases: ['Tidewick', 'Tide Wick'], handles: ['tidewick.example'] }
    },
    { id: 'n:spring-book', type: 'item', kind: 'file', label: 'Spring brand book', text: 'folder' }
  ]);
  await mem.upsertEdges([{ from: 'n:spring-book', to: 'e:tidewick', kind: 'mentions', weight: 3 }]);
  await mem.db.query(`insert into keepers (id, kind, title, who) values ($1, $2, $3, $4)`, [
    'k:artwork',
    'ask',
    'Send the spring artwork',
    'Tide Wick'
  ]);
  const cites = (await ask('how is tidewick doing')).evidence.map((e) => e.cite);
  for (const c of ['thing:e:tidewick', 'node:n:spring-book', 'keeper:k:artwork'])
    assert.ok(cites.includes(c), `${c} in ${cites.join(', ')}`);
});

test('a first name no other person has names that person, written with its capital, and brings what they asked', async () => {
  const mem = await memory();
  const person = (id: string, label: string) => ({
    id,
    type: 'entity' as const,
    label,
    facts: { kind: 'person', aliases: [label], handles: [] }
  });
  // Memory holds full names; two people share the first name Rafe.
  await mem.upsertNodes([
    person('e:imogen', 'Imogen Achterberg'),
    person('e:will', 'Will Okonkwo'),
    person('e:rafe-l', 'Rafe Lindqvist'),
    person('e:rafe-m', 'Rafe Moreau')
  ]);
  for (const [id, title, who] of [
    ['k:kiln', 'Send the kiln rota by Friday', 'Imogen Achterberg'],
    ['k:ladder', 'Bring the ladder back', 'Will Okonkwo'],
    ['k:tent', 'Lend the tent for the weekend', 'Rafe Lindqvist']
  ])
    await mem.db.query(`insert into keepers (id, kind, title, who) values ($1, 'ask', $2, $3)`, [
      id,
      title,
      who
    ]);
  const cites = async (question: string) => (await ask(question)).evidence.map((e) => e.cite);
  const imogen = await cites("What's going on with Imogen?");
  for (const c of ['thing:e:imogen', 'keeper:k:kiln'])
    assert.ok(imogen.includes(c), `${c} in ${imogen.join(', ')}`);
  // A first name two people have names neither.
  const rafe = await cites('What does Rafe need?');
  assert.ok(!rafe.some((c) => /^(thing:e:rafe|keeper:k:tent)/.test(c)), rafe.join(', '));
  // "will" in "when will" is a word, not a name.
  const when = await cites('when will the kiln be free?');
  assert.ok(!when.some((c) => /^(thing:e:will|keeper:k:ladder)/.test(c)), when.join(', '));
  await mem.db.query(`delete from keepers where id in ('k:kiln', 'k:ladder', 'k:tent')`);
});

test('one person met twice, under one full name, is still named by their first name: both nodes are walked', async () => {
  const mem = await memory();
  const person = (id: string) => ({
    id,
    type: 'entity' as const,
    label: 'Ottilie Brandvold',
    facts: { kind: 'person', aliases: ['Ottilie Brandvold'], handles: [] }
  });
  // Met by email and on WhatsApp: two nodes, one name.
  await mem.upsertNodes([person('e:ottilie-mail'), person('e:ottilie-wa')]);
  for (const [id, title] of [
    ['k:quilt', 'Send the quilt pattern'],
    ['k:loom', 'Return the loom shuttle']
  ])
    await mem.db.query(`insert into keepers (id, kind, title, who) values ($1, 'ask', $2, $3)`, [
      id,
      title,
      'Ottilie Brandvold'
    ]);
  const cites = (await ask('What does Ottilie need from me?')).evidence.map((e) => e.cite);
  for (const c of ['thing:e:ottilie-mail', 'thing:e:ottilie-wa', 'keeper:k:quilt', 'keeper:k:loom'])
    assert.ok(cites.includes(c), `${c} in ${cites.join(', ')}`);
  await mem.db.query(`delete from keepers where id in ('k:quilt', 'k:loom')`);
  await mem.db.query(`delete from nodes where id in ('e:ottilie-mail', 'e:ottilie-wa')`);
});

test("a question naming a person carries the user's own replies to them and their words, each apart for the fence, never their lines in a group others write in", async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:odile',
      type: 'entity',
      label: 'Odile Varga',
      facts: { kind: 'person', aliases: ['Odile Varga'], handles: [] }
    }
  ]);
  const at = (h: number) => new Date(2026, 10, 20, h).toISOString();
  for (const [id, h, conversation, who, fromMe, title, detail] of [
    [
      'm:odile-ask',
      10,
      'wa:odile',
      'Odile Varga',
      false,
      'Odile Varga',
      'Can you send the kiln plan?'
    ],
    [
      'm:odile-reply',
      11,
      'wa:odile',
      null,
      true,
      'You to Odile Varga',
      "You'll have it Friday morning"
    ],
    [
      'm:club-odile',
      12,
      'wa:club',
      'Odile Varga',
      false,
      'Odile Varga in Club',
      'Who has the key?'
    ],
    // A line the user forwarded or pasted into her chat: theirs by the store, fenced like the rest.
    [
      'm:odile-fwd',
      11,
      'wa:odile',
      null,
      true,
      'You to Odile Varga',
      'Good morning! Priya would it be possible for Sam to drop off the gear on Friday?'
    ],
    ['m:club-bea', 12, 'wa:club', 'Bea Lund', false, 'Bea Lund in Club', 'Not me'],
    ['m:club-mine', 13, 'wa:club', null, true, 'You to Club', 'Moving the club night to Tuesday']
  ] as const)
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
       values ($1, $2, 'messages', 'WhatsApp', 'message', $3, $4, $5, $6, $7)`,
      [id, at(h), title, detail, who, conversation, fromMe]
    );
  const asked = "What's going on with Odile?";
  const chat = await openGate('chat');
  const recalled = await recall(
    { question: asked, purpose: 'chat', budget: RECALL_BUDGET.chat },
    { gate: chat, now: NOW }
  );
  // The fenced words take room in the budget too: one character short of all of it, a line goes.
  assert.deepEqual(recalled.omitted, []);
  // The list, what they told Uuli and the passages have budgets of their own: only the rest
  // counts against this one.
  const room = recalled.evidence
    .filter(
      (e) =>
        !e.cite.startsWith('list') &&
        !e.passage &&
        !e.cite.startsWith('told:') &&
        e.cite !== 'day' &&
        e.cite !== 'apps'
    )
    .reduce((n, e) => n + roomOf(e), 0);
  const short = await recall(
    { question: asked, purpose: 'chat', budget: room - 1 },
    { gate: await openGate('chat'), now: NOW }
  );
  assert.ok(short.evidence.length < recalled.evidence.length, 'a line was cut for room');
  // With the AI's tools on, as at the start: no one's message words go, fenced or not.
  const tools = await recall(
    { question: asked, purpose: 'chat', budget: RECALL_BUDGET.chat },
    { gate: await openGate('chat'), now: NOW, withText: false }
  );
  const lines = recalled.evidence;
  // Whose a line is comes from the store's from_me, never from its words: a forward is the
  // user's, fenced after "You:" like their reply
  // (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
  const fwd = lines.find((e) => e.cite === 'moment:m:odile-fwd');
  assert.equal(fwd?.text, `You to Odile Varga (WhatsApp, 2026-11-20): ${SLOT}`);
  assert.deepEqual(fwd?.theirs, [
    {
      who: null,
      words: 'Good morning! Priya would it be possible for Sam to drop off the gear on Friday?',
      quoted: true,
      yours: true
    }
  ]);
  // Odile's own words leave her line and go apart, for the fence, with who wrote them, a slot
  // where her quote stood.
  const hers = lines.find((e) => e.cite === 'moment:m:odile-ask');
  assert.equal(hers?.text, `Odile Varga (WhatsApp, 2026-11-20): ${SLOT}`);
  assert.deepEqual(hers?.theirs, [
    { who: 'Odile Varga', words: 'Can you send the kiln plan?', quoted: true }
  ]);
  // Fenced, her words take the budget's room they took quoted in her line, and their letter none.
  assert.equal(
    roomOf(hers!),
    'Odile Varga (WhatsApp, 2026-11-20): "Can you send the kiln plan?"'.length
  );
  const sent = (await chat.seal({ system: [], prompt: recallParts(recalled) })).prompt.text;
  // Lettered in the order sent (today's day, which a chat always carries, comes first). Her
  // label stands where her quote stood, and the day carries its weekday, worked out on the Mac.
  const letter = sent.match(
    /^Odile Varga \(WhatsApp, 2026-11-20 Fri\): \(their words: ([A-Z]+)\)$/m
  )?.[1];
  assert.ok(letter, sent);
  assert.match(
    sent,
    new RegExp(
      `^Odile Varga: <(their_words_[0-9a-f]{24})>\\[${letter}\\] Can you send the kiln plan\\?</\\1>$`,
      'm'
    )
  );
  const unfenced = sent.replace(/<(their_words_[0-9a-f]{24})>[^<]*<\/\1>/g, '');
  for (const words of ['kiln plan', 'Friday morning', 'drop off the gear'])
    assert.equal(unfenced.includes(words), false, words);
  assert.match(
    sent,
    /^You: <(their_words_[0-9a-f]{24})>\[[A-Z]+\] You'll have it Friday morning<\/\1>$/m
  );
  const toolsAsk = tools.evidence.find((e) => e.cite === 'moment:m:odile-ask');
  assert.equal(toolsAsk?.text, 'Odile Varga (WhatsApp, 2026-11-20)');
  assert.equal(toolsAsk?.theirs, undefined);
  const reply = lines.find((e) => e.cite === 'moment:m:odile-reply');
  assert.equal(reply?.text, `You to Odile Varga (WhatsApp, 2026-11-20): ${SLOT}`);
  assert.deepEqual(reply?.theirs, [
    { who: null, words: "You'll have it Friday morning", quoted: true, yours: true }
  ]);
  assert.ok(lines.some((e) => e.cite === 'moment:m:odile-ask'));
  assert.ok(!lines.some((e) => e.cite === 'moment:m:club-mine'), 'a group line is not to her');
  await mem.db.query(`delete from moments where id like 'm:odile-%' or id like 'm:club-%'`);
});

test("a question naming a person carries their list items, a title they wrote apart for the fence and the user's own in the line", async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:odile',
      type: 'entity',
      label: 'Odile Varga',
      facts: { kind: 'person', aliases: ['Odile Varga'], handles: [] }
    }
  ]);
  await mem.db.query(
    `insert into keepers (id, kind, title, who, status, title_by) values
     ('k:odile-ask', 'ask', 'Bring the glaze samples Thursday', 'Odile Varga', 'open', 'them'),
     ('k:odile-mine', 'promise', 'Lend Odile the banding wheel', 'Odile Varga', 'open', 'you')`
  );
  try {
    const asked = "What's going on with Odile?";
    const ask = async (withText: boolean) =>
      (
        await recall(
          { question: asked, purpose: 'chat', budget: RECALL_BUDGET.chat },
          { gate: await openGate('chat'), now: NOW, withText }
        )
      ).evidence;
    const lines = await ask(true);
    const theirsLine = lines.find((e) => e.cite === 'keeper:k:odile-ask');
    // Her title's slot stands in the title's place, at the line's start.
    assert.equal(theirsLine?.text, `${SLOT} (ask, open, with Odile Varga)`);
    assert.deepEqual(theirsLine?.theirs, [
      { who: 'Odile Varga', words: 'Bring the glaze samples Thursday', quoted: false }
    ]);
    // Fenced, her title takes the room the line took with the title in its slot.
    assert.equal(
      roomOf(theirsLine!),
      'Bring the glaze samples Thursday (ask, open, with Odile Varga)'.length
    );
    const mine = lines.find((e) => e.cite === 'keeper:k:odile-mine');
    assert.equal(mine?.text, 'Lend Odile the banding wheel (promise, open, with Odile Varga)');
    assert.equal(mine?.theirs, undefined);
    // With the AI's tools on, her title stays out, fenced or not.
    const tools = (await ask(false)).find((e) => e.cite === 'keeper:k:odile-ask');
    assert.equal(tools?.text, 'A list item (ask, open, with Odile Varga)');
    assert.equal(tools?.theirs, undefined);
  } finally {
    await mem.db.query(`delete from keepers where id like 'k:odile-%'`);
  }
});

test('a question naming a person carries their newest messages before their done items, so done items never cut a new reply', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:odile',
      type: 'entity',
      label: 'Odile Varga',
      facts: { kind: 'person', aliases: ['Odile Varga'], handles: [] }
    }
  ]);
  await mem.db.query(
    `insert into keepers (id, kind, title, who, status, title_by) values
     ('k:odile-open', 'ask', 'Bring the glaze samples Thursday', 'Odile Varga', 'open', 'them'),
     ('k:odile-done1', 'ask', 'Sweep the kiln room', 'Odile Varga', 'done', 'them'),
     ('k:odile-done2', 'promise', 'Lend Odile the banding wheel', 'Odile Varga', 'done', 'you')`
  );
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ('m:odile-yep', $1, 'messages', 'Messages', 'message', 'Odile Varga',
       'Yep I''ll get them', 'Odile Varga', 'im:odile', false)`,
    [new Date(2026, 10, 20, 9).toISOString()]
  );
  try {
    const { evidence } = await recall(
      { question: "What's going on with Odile?", purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW }
    );
    const at = (c: string) => evidence.findIndex((e) => e.cite === c);
    for (const c of ['keeper:k:odile-open', 'moment:m:odile-yep', 'keeper:k:odile-done1'])
      assert.ok(at(c) >= 0, `${c} is sent`);
    // Open items first, then what she said, then what is done.
    assert.ok(at('keeper:k:odile-open') < at('moment:m:odile-yep'));
    assert.ok(at('moment:m:odile-yep') < at('keeper:k:odile-done1'));
    assert.ok(at('moment:m:odile-yep') < at('keeper:k:odile-done2'));
  } finally {
    await mem.db.query(`delete from keepers where id like 'k:odile-%'`);
    await mem.db.query(`delete from moments where id like 'm:odile-%'`);
  }
});

test("someone else's words put back in their slots read as the line did before they were fenced, and the sealed line labels them in that place", async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:marco',
      type: 'entity',
      label: 'Marco Diaz',
      facts: { kind: 'person', aliases: ['Marco Diaz'], handles: [] }
    }
  ]);
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, due_day, found, confidence, title_by)
     values ('k:marco-plan', 'plan', 'Send the revised timeline by Monday', 'Marco Diaz',
       'Messages', '2026-11-23', $1, 'heard', 'them')`,
    [new Date(2026, 10, 19, 12).toISOString()]
  );
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ('m:marco-ask', $1, 'messages', 'Messages', 'message', 'Marco Diaz',
       'Can you send the kiln plan?', 'Marco Diaz', 'imsg:marco', false)`,
    [new Date(2026, 10, 20, 10).toISOString()]
  );
  try {
    const gate = await openGate('chat');
    const { evidence } = await recall(
      { question: "What's going on with Marco Diaz?", purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate, now: NOW }
    );
    const row = evidence.find(
      (e) => e.cite.startsWith('list') && e.theirs?.[0].words.startsWith('Send the revised')
    );
    const message = evidence.find((e) => e.cite === 'moment:m:marco-ask');
    assert.ok(row && message, evidence.map((e) => e.text).join('\n'));
    // As the line read before the words were fenced, with the button the plan has on Your list.
    assert.equal(
      withTheirWords(row),
      'Plan, from Marco Diaz: Send the revised timeline by Monday, Mon 23 Nov (Messages; heard once; noted 2026-11-19). Buttons: Add to Calendar'
    );
    assert.equal(
      withTheirWords(message),
      'Marco Diaz (Messages, 2026-11-20): "Can you send the kiln plan?"'
    );
    // Sealed, each line carries its label where its words stood.
    const sealed = async (line: typeof row) =>
      (
        await gate.seal({
          system: [],
          prompt: recallParts({ evidence: [line], omitted: [], gaps: [] })
        })
      ).prompt.text;
    assert.match(
      await sealed(row),
      /^Plan, from Marco Diaz: \(their words: A\), Mon 23 Nov \(Messages; heard once; noted 2026-11-19 Thu\)\. Buttons: Add to Calendar$/m
    );
    assert.match(
      await sealed(message),
      /^Marco Diaz \(Messages, 2026-11-20 Fri\): \(their words: A\)$/m
    );
  } finally {
    await mem.db.query(`delete from keepers where id = 'k:marco-plan'`);
    await mem.db.query(`delete from moments where id = 'm:marco-ask'`);
    await mem.db.query(`delete from nodes where id = 'e:marco'`);
  }
});

/** Runs `body` with this process's clock in `zone`, then puts the zone back. */
async function inZone<T>(zone: string, body: () => Promise<T>): Promise<T> {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await body();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

test('a message at 00:30 with someone named is dated its calendar date, west of Greenwich too', async () => {
  // New York: 00:30 on Thursday is 05:30 in Greenwich, already Thursday there.
  const line = await inZone('America/New_York', async () => {
    const mem = await memory();
    await mem.upsertNodes([
      {
        id: 'e:marisol',
        type: 'entity',
        label: 'Marisol',
        facts: { kind: 'person', aliases: ['Marisol'], handles: [] }
      }
    ]);
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, who) values
       ('m:marisol-late', $1, 'messages', 'Messages', 'message', 'Marisol', 'Marisol')`,
      [new Date(2026, 10, 19, 0, 30).toISOString()]
    );
    const r = await recall(
      { question: 'what did Marisol say', purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: new Date(2026, 10, 20, 15) }
    );
    return r.evidence.find((e) => e.cite === 'moment:m:marisol-late')?.text;
  });
  assert.equal(line, 'Marisol (Messages, 2026-11-19)');
});

test('a repeated event says each other date as its own local date, east of Greenwich too', async () => {
  // Kiritimati, 14 hours ahead: 00:30 on 4 December is still 3 December in Greenwich.
  const line = await inZone('Pacific/Kiritimati', async () => {
    const mem = await memory();
    await mem.upsertNodes(
      [2, 4].map((d) => ({
        id: `u:kiln-night-${d}`,
        type: 'item' as const,
        kind: 'upcoming',
        label: 'Kiln night',
        text: `Coming up on 2026-12-0${d}: "Kiln night" (meeting).`,
        at: new Date(2026, 11, d, 0, 30).toISOString(),
        weight: 1
      }))
    );
    const r = await recall(
      { question: 'when is kiln night', purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: new Date(2026, 10, 30, 12) }
    );
    return r.evidence.find((e) => e.text.startsWith('Kiln night:'))?.text;
  });
  assert.equal(
    line,
    'Kiln night: Coming up on 2026-12-02: "Kiln night" (meeting). Also on 2026-12-04, the dates search found; there may be more.'
  );
});

test('a line that names nothing gets what the earlier lines named', async () => {
  const mem = await memory();
  await mem.upsertNodes([
    {
      id: 'e:wenonah',
      type: 'entity',
      label: 'Wenonah',
      facts: { kind: 'person', aliases: ['Wenonah'], handles: [] }
    }
  ]);
  const r = await recall(
    { question: 'and why?', purpose: 'chat', budget: RECALL_BUDGET.chat },
    { gate: await openGate('chat'), now: NOW, earlier: ['is Wenonah still upset with me?'] }
  );
  assert.ok(
    r.evidence.some((e) => e.cite === 'thing:e:wenonah'),
    r.evidence.map((e) => e.cite).join(', ')
  );
  // The question alone names no one.
  const alone = await ask('and why?');
  assert.ok(!alone.evidence.some((e) => e.cite === 'thing:e:wenonah'));
});

test('when the fill cuts part of a section the prompt says which part was not included', async () => {
  const mem = await memory();
  await mem.upsertNodes(
    ['first', 'second', 'third'].map((n) => ({
      id: `n:quillfeather-${n}`,
      type: 'item' as const,
      kind: 'file',
      label: `Quillfeather ${n} draft`,
      text: 'a chapter'
    }))
  );
  const full = await ask('where are the quillfeather drafts', 1e9);
  assert.ok(full.evidence.length >= 3, 'the question finds every draft');
  const r = await ask('where are the quillfeather drafts', full.evidence[0].text.length + 1);
  const block = recallParts(r).find(
    (p) => typeof p === 'object' && 'heading' in p && p.heading === NOT_INCLUDED
  );
  assert.ok(block, 'the prompt has the block that says what was left out');
  const said = JSON.stringify(block);
  assert.match(said, /\d+ of \d+ sent \(no room\)/);
});

test('a recall with no question sends no belief for being near it', async () => {
  const mem = await memory();
  await seedBeliefs([belief({ id: 'uuli.topics:kites', statement: 'Into kite building' })]);
  const r = await recall(
    { purpose: 'mcp:who_am_i', budget: RECALL_BUDGET.mcp },
    { gate: await openGate('mcp:who_am_i'), now: NOW, withText: false }
  );
  assert.ok(
    !r.evidence.some((e) => /kite/i.test(e.text)),
    r.evidence.map((e) => e.text).join('\n')
  );
});

test("the reveal's headline sends only the sentences whose claims stand, once the user said That's wrong to one", async () => {
  const mem = await memory();
  const reveal = {
    headline: 'A night owl who builds kites.',
    observations: [
      { claim: 'You fly kites every weekend', confidence: 'medium', evidence: [] },
      { claim: 'You work late into the night', confidence: 'medium', evidence: [] }
    ],
    questions: [],
    withheld: [],
    createdAt: '2026-11-19T00:00:00.000Z'
  } as unknown as Reveal;
  await mem.saveReveal('reveal-kites', 'run-kites', reveal);
  await seedBeliefs(
    reveal.observations.map((o) => ({
      id: o.id,
      statement: o.claim,
      about: o.about ?? [],
      kind: 'trait' as const,
      confidence: o.confidence,
      status: 'heard' as const,
      evidence: [],
      since: reveal.createdAt,
      lastConfirmed: reveal.createdAt,
      receipts: o.evidence.map(({ source, detail }) => ({ source, detail })),
      by: 'uuli.reveal'
    }))
  );
  // The headline as the reveal builds it: a claim per sentence, a part resting on each.
  reveal.headline = 'A night owl who builds kites. You keep a tidy workbench.';
  await formHeadline(reveal, new Date(reveal.createdAt));
  const headline = async () =>
    (await ask('who am I', 1e9)).evidence.find((e) => e.cite === 'reveal')?.text ?? '';
  assert.ok((await headline()).includes('A night owl who builds kites.'), 'sent before');
  await partsNotRight('reveal:headline', [0], { words: 'I go to bed at ten' });
  const after = await headline();
  assert.ok(!after.includes('night owl'), after);
  assert.ok(after.includes('You keep a tidy workbench.'), after);
  await mem.db.query(`delete from renderings`);
});

test("search_memory sends a belief Uuli formed and the user never confirmed only marked as Uuli's guess", async () => {
  const mem = await memory();
  await seedBeliefs([
    belief({ id: 'uuli.topics:origami', statement: 'Into origami', embedding: axis(8) }),
    belief({
      id: 'uuli.topics:knots',
      statement: 'Into sailing knots',
      status: 'confirmed',
      embedding: axis(8)
    }),
    belief({
      id: 'you:paper',
      statement: 'I fold paper cranes for my nieces',
      kind: 'fact',
      by: 'you',
      embedding: axis(8)
    })
  ]);
  pinned.set('what do I fold', axis(8));
  const r = await recall(
    { question: 'what do I fold', purpose: 'mcp:search_thoughts', budget: RECALL_BUDGET.mcp },
    { gate: await openGate('mcp:search_thoughts'), now: NOW, withText: false }
  );
  const cites = new Map(
    await Promise.all(
      ['uuli.topics:origami', 'uuli.topics:knots', 'you:paper'].map(
        async (id) => [id, await citeFor(id)] as const
      )
    )
  );
  const line = (id: string) => r.evidence.find((e) => e.cite === cites.get(id))?.text ?? '';
  // A claim Uuli formed is its guess until the user says it still holds; theirs never is.
  assert.ok(line('uuli.topics:origami').endsWith(GUESS_MARK), line('uuli.topics:origami'));
  for (const id of ['uuli.topics:knots', 'you:paper']) {
    assert.ok(line(id), `${id} is sent`);
    assert.ok(!line(id).includes(GUESS_MARK), line(id));
  }
});

test('memory and a topic go only when they reach the relevance floor against the question', async () => {
  const mem = await memory();
  // Unit vectors at a set cosine to the question's axis, each off along its own spare axis.
  const at = (cosine: number, spare: number) =>
    axis(9).map((x, j) => x * cosine + (j === spare ? Math.sqrt(1 - cosine ** 2) : 0));
  pinned.set('what about sextants?', axis(9));
  const node = (id: string, label: string, embedding: number[]) => ({
    id,
    type: 'item' as const,
    kind: 'file',
    label,
    text: 'notes',
    embedding
  });
  const topic = (id: string, tokens: string[], embedding: number[]) => ({
    id,
    type: 'topic' as const,
    label: tokens.join(', '),
    text: tokens.join(', '),
    tokens,
    weight: 1,
    embedding
  });
  await mem.upsertNodes([
    node('n:harbour-chart', 'Harbour chart', at(RELEVANT + 0.05, 380)),
    node('n:tide-almanac', 'Tide almanac', at(RELEVANT - 0.05, 381)),
    topic('t:lighthouse', ['lighthouse', 'lamp'], at(RELEVANT + 0.05, 382)),
    topic('t:moorings', ['moorings', 'buoys'], at(RELEVANT - 0.05, 383))
  ]);
  const cites = (await ask('what about sextants?')).evidence.map((e) => e.cite);
  for (const c of ['node:n:harbour-chart', 'topic:t:lighthouse'])
    assert.ok(cites.includes(c), `${c} in ${cites.join(', ')}`);
  for (const c of ['node:n:tide-almanac', 'topic:t:moorings'])
    assert.ok(!cites.includes(c), `${c} in ${cites.join(', ')}`);
});

test("every MCP reader that sends a belief or a picture line sends Uuli's guess only with its mark", async () => {
  const { memorySecrets, useSecretStore } = await import('@uuli/platform');
  const { syncInferred } = await import('../src/lib/server/cares/store.ts');
  useSecretStore(memorySecrets());
  const mem = await memory();
  if (!(await mem.latestReveal()))
    await mem.saveReveal('r-guess', 'run-guess', {
      headline: 'Someone who makes things by hand.',
      observations: [],
      questions: [],
      withheld: [],
      createdAt: '2026-11-01T00:00:00.000Z'
    } as unknown as Reveal);
  // One guess of each kind a reader sends: a belief Uuli formed, a line a chat heard, and a care
  // Uuli is sure of that an open item touches, so my_list's why carries it.
  const guesses = ['Into marquetry boxes', 'You swim at the lido', 'Inlay veneers'];
  await seedBeliefs([
    belief({ id: 'uuli.topics:marquetry', statement: guesses[0], embedding: axis(7) }),
    belief({ id: 'learned:lido', statement: guesses[1], by: LEARNED_BY, embedding: axis(7) })
  ]);
  await syncInferred(
    [
      {
        id: 'work:topic:inlay',
        area: 'work',
        statement: `${guesses[2]} is a big part of your work right now`,
        question: 'q?',
        evidence: [],
        score: 92
      }
    ],
    NOW
  );
  await mem.db.query(
    `insert into keepers (id, kind, title, app, found, confidence, committed, catchup, title_by)
     values ('k-inlay', 'remember', 'Order the inlay samples', 'Uuli', $1, 'heard', false, false, 'you')`,
    [new Date().toISOString()]
  );
  const query = 'What do I make and where do I swim?';
  pinned.set(query, axis(7));
  // Every tool, so a new one fails the type check until it is placed here. A reader sends Uuli's
  // guesses, each with the mark; null: it sends no belief and no picture line.
  const readers: Record<McpTool, { args?: object } | null> = {
    who_am_i: {},
    search_thoughts: { args: { query } },
    how_i_work: {},
    my_list: {},
    my_rules: null,
    list_buckets: null,
    explore: null,
    working_on: null,
    my_day: null,
    app_time: null,
    close_item: null,
    set_due: null,
    read_text: null,
    capture_thought: null,
    update_thought: null,
    forget_thought: null,
    list_thoughts: null,
    why_believe: null,
    thought_stats: null
  };
  const seen: Record<string, { guesses: number; unmarked: string[] }> = {};
  for (const [tool, reader] of Object.entries(readers)) {
    if (!reader) continue;
    const said = await call(tool as McpTool, { ...reader.args });
    // Each place a guess is said, up to the end of the string it stands in.
    const places = guesses.flatMap((g) =>
      [...said.matchAll(new RegExp(`${g}[^"]*`, 'gi'))].map((m) => m[0])
    );
    seen[tool] = {
      guesses: places.length,
      unmarked: places.filter((p) => !p.includes(GUESS_MARK))
    };
  }
  const sent = Object.entries(readers).flatMap(([tool, r]) => (r ? [tool] : []));
  assert.deepEqual(
    sent.map((tool) => ({
      tool,
      unmarked: seen[tool].unmarked,
      sendsAGuess: seen[tool].guesses > 0
    })),
    sent.map((tool) => ({ tool, unmarked: [], sendsAGuess: true }))
  );
});

describe('what recall keeps back', () => {
  before(emptyMemory);

  // A stand-in for the embedding model: every text its own direction.
  const fakeEmbedder = ownAxes();

  before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

  // Friday 20 November 2026, 3 pm, local time.
  const NOW = new Date(2026, 10, 20, 15, 0);
  const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

  function belief(over: Partial<SeedLine> & Pick<SeedLine, 'id' | 'statement'>): SeedLine {
    return {
      about: [],
      kind: 'fact',
      confidence: 'medium',
      status: 'heard',
      evidence: [],
      since: '2026-01-01T00:00:00.000Z',
      lastConfirmed: '2026-11-01T00:00:00.000Z',
      receipts: [],
      by: 'uuli.reveal',
      ...over
    };
  }

  const texts = (r: { evidence: { text: string }[] }) => r.evidence.map((e) => e.text).join('\n');

  test('a learned line the user corrected reaches a connected AI only in the words of their correction, never as the claim', async () => {
    await seedBeliefs([
      belief({
        id: 'b:learned-corrected',
        statement: 'You keep bees on the roof',
        yourWords: 'only my neighbour keeps bees',
        status: 'corrected',
        by: LEARNED_BY
      })
    ]);
    const ask = async (purpose: 'chat' | 'mcp:search_thoughts') =>
      texts(
        await recall(
          { question: 'Do I keep bees?', purpose, budget: RECALL_BUDGET.chat },
          { gate: await openGate(purpose), now: NOW, withText: purpose === 'chat' }
        )
      );
    // A corrected claim reaches no prompt: their word stands in its place, inside Uuli and out.
    for (const purpose of ['chat', 'mcp:search_thoughts'] as const) {
      const got = await ask(purpose);
      assert.match(got, /They told Uuli \([^)]+\): only my neighbour keeps bees/);
      assert.doesNotMatch(got, /You keep bees on the roof/);
    }
  });

  test('a claim retired after the window asked about is not read as changed in it', async () => {
    await seedBeliefs([
      belief({
        id: 'b:pottery',
        statement: 'You throw pottery on Tuesdays',
        by: 'uuli.mirror',
        since: daysAgo(30)
      })
    ]);
    // Its writer stopped forming it, so its claim is retired.
    const { apply } = await import('../src/lib/server/truth/apply.ts');
    await apply('test', [{ op: 'retire', target: claimFor('b:pottery')! }]);
    const got = texts(
      await recall(
        {
          question: 'What changed then?',
          when: { from: daysAgo(40), to: daysAgo(20) },
          purpose: 'chat',
          budget: RECALL_BUDGET.chat
        },
        { gate: await openGate('chat'), now: NOW }
      )
    );
    assert.doesNotMatch(got, /pottery/);
  });

  test("a line recall holds back counts once on the caller's gate, however often the gate judges it", async () => {
    const mem = await memory();
    // The list is sent whole, so only the secret check keeps an item out.
    await mem.db.query(
      `insert into keepers (id, kind, title) values
       ('k-brace', 'ask', 'Read me the orthodontist portal password: orchard42'),
       ('k-quince', 'ask', 'Make quince paste in October')`
    );
    const gate = await openGate('chat');
    const r = await recall(
      { question: 'What is on my list?', purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate, now: NOW }
    );
    assert.doesNotMatch(JSON.stringify(r), /orthodontist/);
    assert.ok(
      r.evidence.some((e) => e.cite === 'list:k-quince'),
      'the other item goes'
    );
    assert.deepEqual(gate.withheld(), [{ category: 'credentials', count: 1 }]);
    // A caller not yet recording the gate's count reads the same hold from recall.
    assert.deepEqual(r.withheld, [{ category: 'credentials', count: 1 }]);
    await gate.seal({ system: [], prompt: recallParts(r) });
    assert.deepEqual(gate.withheld(), [{ category: 'credentials', count: 1 }]);
    await mem.db.query(`delete from keepers where id in ('k-brace', 'k-quince')`);
  });

  test('a source the last scan read in part gives the prompt a line that names no part', async () => {
    const { noteGaps } = await import('../src/lib/server/sources/gaps.ts');
    await noteGaps('browser', NOW.toISOString(), [
      { part: 'Profile 2 of Sam Okafor', why: 'denied' }
    ]);
    const r = await recall(
      { question: 'What did I read?', purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW }
    );
    assert.equal(r.gaps.length, 1);
    assert.match(r.gaps[0], /read in part: some needs your permission/);
    const said = JSON.stringify(recallParts(r));
    assert.match(said, /What Uuli could not include/);
    assert.doesNotMatch(said, /Profile 2|Okafor/);
    await noteGaps('browser', NOW.toISOString(), []);
  });

  test('a line the gate holds keeps its number, so the next line sent is never named by it', async () => {
    const mem = await memory();
    // A care the secret check holds, and a list item, sent after the cares, so the care's number
    // falls among the numbers sent.
    const { syncInferred } = await import('../src/lib/server/cares/store.ts');
    await syncInferred(
      [
        {
          id: 'joys:tuba',
          area: 'joys',
          statement: 'Your tuba locker password: orchard42 matters to you',
          question: 'q?',
          evidence: [],
          score: 92
        }
      ],
      NOW
    );
    await mem.db.query(
      `insert into keepers (id, kind, title) values ('k-rota', 'ask', 'Send the shed rota')`
    );
    await seedBeliefs([
      belief({ id: 'b:gooseberry', statement: 'I grow gooseberries by the shed', by: 'you' })
    ]);
    const r = await recall(
      { question: 'What is on my list before work?', purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW }
    );
    assert.doesNotMatch(JSON.stringify(r), /tuba/);
    assert.ok(
      r.evidence.some((e) => e.cite === 'list:k-rota'),
      'the next item goes'
    );
    const numbers = r.evidence.map((e) => e.n);
    const missing = Array.from({ length: Math.max(...numbers) }, (_, i) => i + 1).filter(
      (n) => !numbers.includes(n)
    );
    // The held care keeps its number unsent (docs/decisions/2026-12-07_held-never-missing.md).
    assert.equal(missing.length, 1, `numbers sent: ${numbers.join(', ')}`);
    await mem.db.query(`delete from keepers where id = 'k-rota'`);
    await mem.db.query(`delete from cares where id = 'joys:tuba'`);
  });
});

describe("recall's ranked lists", () => {
  // Recall's ranked lists: a line shows and sorts by its heaviest item, and coming events of equal
  // weight come soonest first by recall's clock, with those already started after. Over a throwaway
  // memory and a fake embedder. Every name is made up.
  before(emptyMemory);

  // A stand-in for the embedding model: every text its own direction, plus one they all share, so
  // every item with a vector is close enough to the question to be a hit (recall's RELEVANT floor)
  // and its kind gets a ranked list.
  const axis = (i: number) =>
    Array.from({ length: DIM }, (_, j) =>
      j === i % DIM ? 1 / Math.hypot(1, 1.2) : j === 0 ? 1.2 / Math.hypot(1, 1.2) : 0
    );
  const seen = new Map<string, number[]>();
  before(async () =>
    (await import('@uuli/models')).useEmbedder(async (texts) =>
      texts.map((t) => {
        if (!seen.has(t)) seen.set(t, axis(200 + seen.size));
        return seen.get(t)!;
      })
    )
  );

  // Recall's clock, years from the wall clock's, so a list sorted by the wall clock instead fails.
  const NOW = new Date('2031-01-15T12:00:00.000Z');
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;

  let n = 0;
  function item(kind: string, label: string, weight: number, at: Date): NodeInput {
    n += 1;
    return {
      id: `i:${n}`,
      type: 'item',
      kind,
      label,
      text: `${label} (${kind})`,
      at: at.toISOString(),
      weight,
      embedding: axis(n)
    };
  }
  const ahead = (days: number) => new Date(NOW.getTime() + days * DAY);

  /** The ranked lines recall sends for one kind, in order. */
  async function ranked(kind: string): Promise<string[]> {
    const r = await recall(
      { question: 'what is coming up', purpose: 'chat', budget: 1e9 },
      { gate: await openGate('chat'), now: NOW }
    );
    return r.evidence.filter((e) => e.text.startsWith(`${kind} #`)).map((e) => e.text);
  }

  beforeEach(async () => {
    await (await memory()).db.query(`delete from nodes`);
  });

  test('a line shows and sorts by its heaviest item, in a kind other than coming events', async () => {
    await (
      await memory()
    ).upsertNodes([
      item('app', 'Inkwell', 50, NOW),
      item('app', 'Kiln', 3, NOW),
      item('app', 'Kiln', 80, NOW),
      item('app', 'Tidepool', 5, NOW),
      item('app', 'Loom', 20, NOW)
    ]);
    assert.deepEqual(await ranked('app'), [
      'app #1: Kiln (80), 2 of them',
      'app #2: Inkwell (50)',
      'app #3: Loom (20)',
      'app #4: Tidepool (5)'
    ]);
  });

  test('coming events of equal weight come soonest first, not by name', async () => {
    await (
      await memory()
    ).upsertNodes([
      item('upcoming', 'Zumba', 1, ahead(1)),
      item('upcoming', 'Art fair', 1, ahead(3)),
      item('upcoming', 'Movie night', 1, ahead(2)),
      item('upcoming', 'Book swap', 1, ahead(4))
    ]);
    assert.deepEqual(await ranked('upcoming'), [
      'upcoming #1: Zumba (1)',
      'upcoming #2: Movie night (1)',
      'upcoming #3: Art fair (1)',
      'upcoming #4: Book swap (1)'
    ]);
  });

  test('a coming event that started since the scan sorts after those still ahead', async () => {
    await (
      await memory()
    ).upsertNodes([
      item('upcoming', 'Aardvark talk', 1, new Date(NOW.getTime() - 2 * HOUR)),
      item('upcoming', 'Zumba', 1, ahead(1)),
      item('upcoming', 'Movie night', 1, ahead(2)),
      item('upcoming', 'Art fair', 1, ahead(3))
    ]);
    assert.deepEqual(await ranked('upcoming'), [
      'upcoming #1: Zumba (1)',
      'upcoming #2: Movie night (1)',
      'upcoming #3: Art fair (1)',
      'upcoming #4: Aardvark talk (1)'
    ]);
  });

  test('a repeated event with one date passed and one ahead sorts by the one ahead', async () => {
    await (
      await memory()
    ).upsertNodes([
      item('upcoming', 'Standup', 1, ahead(-1)),
      item('upcoming', 'Standup', 1, ahead(5)),
      item('upcoming', 'Lunch', 1, ahead(2)),
      item('upcoming', 'Yoga', 1, ahead(6)),
      item('upcoming', 'Choir', 1, ahead(7))
    ]);
    assert.deepEqual(await ranked('upcoming'), [
      'upcoming #1: Lunch (1)',
      'upcoming #2: Standup (1), 2 of them',
      'upcoming #3: Yoga (1)',
      'upcoming #4: Choir (1)'
    ]);
  });

  test('of more than 25 coming events, the 25 kept are the soonest still ahead', async () => {
    // Thirty events whose names run backwards against their dates, so name order keeps the latest.
    const names = Array.from({ length: 30 }, (_, i) => `Event ${String(30 - i).padStart(2, '0')}`);
    await (
      await memory()
    ).upsertNodes(names.map((name, i) => item('upcoming', name, 1, ahead(i + 1))));
    assert.deepEqual(
      await ranked('upcoming'),
      names.slice(0, 25).map((name, i) => `upcoming #${i + 1}: ${name} (1)`)
    );
  });

  test('a kind other than coming events keeps equal weights in name order, whatever their dates', async () => {
    await (
      await memory()
    ).upsertNodes([
      item('app', 'Tidepool', 5, ahead(1)),
      item('app', 'Inkwell', 5, ahead(4)),
      item('app', 'Loom', 5, ahead(2)),
      item('app', 'Kiln', 5, ahead(3))
    ]);
    assert.deepEqual(await ranked('app'), [
      'app #1: Inkwell (5)',
      'app #2: Kiln (5)',
      'app #3: Loom (5)',
      'app #4: Tidepool (5)'
    ]);
  });
});

describe('the find search', () => {
  // The find search: the stored moments and open list items nearest a question in meaning, each
  // line built through the caller's gate. Every person, message and page here is made up.
  before(emptyMemory);
  let mem: Awaited<ReturnType<typeof memory>>;
  let db: typeof mem.db;
  before(async () => {
    mem = await memory();
    db = mem.db;
  });

  const NOW = new Date('2031-03-14T12:00:00.000Z');
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

  /** Meanings the fake embedder knows, one dimension each; anything else sits on the last. */
  const MEANINGS = [/\bkiln\b/i, /\bglaze\b/i];
  const unit = (dim: number) => Array.from({ length: 384 }, (_, d) => (d === dim ? 1 : 0));
  const vectorOf = (t: string) => {
    const i = MEANINGS.findIndex((m) => m.test(t));
    return unit(i === -1 ? 383 : i);
  };
  /** Every embed call the code under test made, with the texts it gave. */
  let calls: string[][] = [];
  const counting = async (texts: string[]) => {
    calls.push(texts);
    return texts.map(vectorOf);
  };
  before(() => useEmbedder(counting));

  beforeEach(async () => {
    forgetOwnerNames();
    for (const t of ['events', 'moments', 'keepers', 'reveals']) await db.query(`delete from ${t}`);
    await db.query(`delete from guardrails where not builtin`);
    await mem.setSetting('processors', {});
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });
    calls = [];
  });

  type MomentIn = {
    id: string;
    kind: string;
    title: string;
    detail?: string;
    at?: string;
    app?: string;
    who?: string;
    fromMe?: boolean;
  };

  /** Stores moments with the vectors the processor would give them, and forgets those embed calls. */
  async function storeMoments(list: MomentIn[]): Promise<void> {
    for (const m of list)
      await db.query(
        `insert into moments (id, at, source, app, kind, title, detail, who, from_me)
         values ($1, $2, 'test', $3, $4, $5, $6, $7, $8)`,
        [
          m.id,
          m.at ?? ago(60),
          m.app ?? null,
          m.kind,
          m.title,
          m.detail ?? null,
          m.who ?? null,
          m.fromMe ?? false
        ]
      );
    await setMomentEmbeddings(
      db,
      list.map((m) => ({ id: m.id, embedding: vectorOf(`${m.title}\n${m.detail ?? ''}`) }))
    );
  }

  async function storeKeeper(
    id: string,
    title: string,
    over: { who?: string; reply?: string } = {}
  ) {
    await db.query(
      `insert into keepers (id, kind, title, who, reply, status) values ($1, 'ask', $2, $3, $4, 'open')`,
      [id, title, over.who ?? null, over.reply ?? null]
    );
  }

  /** The found lines as search_memory gives them. */
  const asValue = (lines: Awaited<ReturnType<typeof findLines>>) => lines.map(foundValue);

  /** Whose each line's words are, in the order the line carries them. */
  const whoseWords = (lines: Awaited<ReturnType<typeof findLines>>) =>
    lines.map((l) => l.words.map((w) => w.whose));

  test('one find search embeds the question and the open list once each, and gives at most eight moments and four list items', async () => {
    await storeMoments(
      Array.from({ length: 20 }, (_, i) => ({
        id: `visit:${i}`,
        kind: 'visit',
        title: `Kiln firing notes ${i}`,
        detail: 'kiln.example',
        at: ago(60 + i)
      }))
    );
    for (let i = 0; i < 6; i++) await storeKeeper(`k${i}`, `Book the kiln slot ${i}`);
    calls = [];

    const gate = await openGate('chat');
    const lines = await findLines('When is the kiln firing?', { gate, now: NOW, withText: true });

    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], ['When is the kiln firing?']);
    assert.equal(calls[1].length, 6);
    assert.equal(lines.filter((l) => l.kind === 'visit').length, FIND_MOMENTS);
    assert.equal(lines.filter((l) => l.kind === 'list').length, FIND_KEEPERS);
    assert.equal(FIND_MOMENTS, 8);
    assert.equal(FIND_KEEPERS, 4);
  });

  test('a moment that happened after the time asked about is never found', async () => {
    await storeMoments([
      { id: 'visit:before', kind: 'visit', title: 'Kiln manual', detail: 'kiln.example' },
      {
        id: 'visit:after',
        kind: 'visit',
        title: 'Kiln repair',
        detail: 'kiln.example',
        at: new Date(NOW.getTime() + 3_600_000).toISOString()
      }
    ]);
    const gate = await openGate('chat');
    const lines = await findLines('kiln', { gate, now: NOW, withText: true });
    assert.deepEqual(
      lines.map((l) => l.text),
      ['Page: Kiln manual [kiln.example]']
    );
  });

  test('a stored moment the secret check holds is held on the way out, counted once through the seal', async () => {
    await storeMoments([
      {
        id: 'visit:login',
        kind: 'visit',
        title: 'Kiln login: reset your password: orchard42 at Hartwell',
        detail: 'hartwell.example'
      },
      { id: 'visit:shop', kind: 'visit', title: 'Kiln shelves for sale', detail: 'shop.example' }
    ]);

    const gate = await openGate('chat');
    const lines = await findLines('kiln', { gate, now: NOW, withText: true });
    assert.deepEqual(
      lines.map((l) => l.text),
      ['Page: Kiln shelves for sale [shop.example]']
    );
    const sent = await gate.seal({ system: [], prompt: findPart(lines) });
    assert.doesNotMatch(sent.prompt.text, /Hartwell/i);
    assert.deepEqual(gate.withheld(), [{ category: 'credentials', count: 1 }]);
  });

  test('on search_memory no other person’s words go, and the user’s own sent words go fenced as theirs to own', async () => {
    await storeMoments([
      {
        id: 'imessage:1',
        kind: 'message',
        title: 'Sam',
        detail: 'Can you bring the kiln key at six?',
        app: 'Messages',
        who: 'Sam'
      },
      {
        id: 'imessage:2',
        kind: 'message',
        title: 'You to Sam',
        detail: 'I will bring the kiln key.',
        app: 'Messages',
        fromMe: true
      }
    ]);
    await storeKeeper('k1', 'Bring the kiln key', { who: 'Sam', reply: 'Yes, kiln key at six.' });

    const gate = await openGate('mcp:search_thoughts');
    const lines = await findLines('kiln key', { gate, now: NOW, withText: true });
    // The two messages are equally near, so their order is not asserted.
    assert.deepEqual(
      lines.map((l) => `${l.kind}: ${l.words.map((w) => w.whose).join(', ') || 'no words'}`).sort(),
      ['list: yours', 'message: no words', 'message: yours']
    );
    const sent = (await gate.sealValue(asValue(lines))).text;
    assert.doesNotMatch(sent, /six\?/);
    assert.doesNotMatch(sent, /Bring the kiln key/);
    assert.match(sent, /You: <their_words_\w+>I will bring the kiln key\.<\/their_words_\w+>/);
    assert.match(sent, /You: <their_words_\w+>Yes, kiln key at six\.<\/their_words_\w+>/);
    // search_memory gives each line's words as a list: the list item's is the user's reply alone.
    const listed = asValue(lines).filter((v) => v.kind === 'list');
    assert.deepEqual(
      listed.map((v) => [v.what, v.words?.length]),
      [['A list item (ask, open)', 1]]
    );
  });

  test('a line the user forwarded or pasted is theirs by the store, and leaves only fenced after "You:"', async () => {
    // Whose a line is comes from from_me, never from its words: no greeting is read
    // (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
    const forwarded = 'Hi Jodie, could you send the kiln rota by Friday?';
    await storeMoments([
      {
        id: 'whatsapp:1',
        kind: 'message',
        title: 'You to Pottery group',
        detail: forwarded,
        app: 'WhatsApp',
        fromMe: true
      }
    ]);
    await storeKeeper('k1', 'Send the kiln rota', {
      reply: 'Good morning! Jodie would it be ok to send the kiln rota?'
    });
    const unfenced = (text: string) => text.replace(/<(their_words_\w+)>[^<]*<\/\1>/g, '');

    const mcp = await openGate('mcp:search_thoughts');
    const found = await findLines('kiln rota', { gate: mcp, now: NOW, withText: true });
    assert.deepEqual(whoseWords(found), [['yours'], ['yours']]);
    const value = (await mcp.sealValue(asValue(found))).text;
    assert.doesNotMatch(unfenced(value), /rota by|Jodie would/);
    assert.match(
      value,
      /You: <(their_words_\w+)>Hi Jodie, could you send the kiln rota by Friday\?<\/\1>/
    );

    // In a chat the list item's title, someone else's, goes fenced too, before the user's reply.
    const chat = await openGate('chat');
    const inChat = await findLines('kiln rota', { gate: chat, now: NOW, withText: true });
    assert.deepEqual(whoseWords(inChat), [['yours'], ['theirs', 'yours']]);
    const prompt = (await chat.seal({ system: [], prompt: findPart(inChat) })).prompt.text;
    assert.match(prompt, /You: <(their_words_\w+)>[^<]*rota by Friday\?<\/\1>/);
    assert.doesNotMatch(unfenced(prompt), /kiln rota|rota by|Jodie would/);
    // The item's line names it without the title, which goes only inside the fence.
    assert.equal(inChat.find((l) => l.kind === 'list')?.text, 'A list item (ask, open)');
    assert.match(prompt, /<(their_words_\w+)>Send the kiln rota<\/\1>/);
  });

  test('moments get their meaning vector once, and with no embedder the processor listens to nothing', async () => {
    const visit = (n: number): UuliEvent => ({
      id: `browser.visits:${ago(n)}:kiln.example`,
      at: ago(n),
      seen: NOW.toISOString(),
      source: 'browser.visits',
      kind: 'visit',
      handles: [],
      body: { title: `Kiln page ${n}`, host: 'kiln.example', browser: 'Safari' }
    });
    await mem.appendEvents([visit(30)]);
    await runProcessors([moments, momentVectors], { now: NOW });
    await mem.appendEvents([visit(20)]);
    await runProcessors([moments, momentVectors], { now: NOW });

    assert.deepEqual(calls, [['Kiln page 30\nkiln.example'], ['Kiln page 20\nkiln.example']]);
    const r = await db.query(`select id from moments where embedding is null`);
    assert.equal(r.rows.length, 0);

    useEmbedder(null);
    try {
      assert.deepEqual(momentVectors.listens, []);
      assert.equal(await momentVectors.active(NOW), false);
    } finally {
      useEmbedder(counting);
    }
  });
});

describe('the list packed first', () => {
  before(emptyMemory);

  // A stand-in for the embedding model: every text its own direction, plus the last one every
  // vector here shares, so every stored node is close enough to any question to clear recall's
  // RELEVANT floor and be among the nearest hits.
  /** A unit vector, as the model's are, along direction `i` and the shared one. */
  const near = (i: number) =>
    Array.from({ length: DIM }, (_, j) =>
      j === i ? 1 / Math.hypot(1, 1.2) : j === DIM - 1 ? 1.2 / Math.hypot(1, 1.2) : 0
    );
  const seen = new Map<string, number[]>();
  const fakeEmbedder = async (texts: string[]) =>
    texts.map((t) => {
      if (!seen.has(t)) seen.set(t, near(seen.size));
      return seen.get(t)!;
    });

  before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

  // Friday 20 November 2026, 3 pm, local time.
  const NOW = new Date(2026, 10, 20, 15, 0);
  const OWE_QUESTION = 'What do I owe people?';
  const OTHER_QUESTION = 'What am I into?';
  const DAY_QUESTION = 'What is due today?';
  const HITS = 10;

  const ask = async (question: string, budget: number) => {
    const r = await recall(
      { question, purpose: 'chat', budget },
      { gate: await openGate('chat'), now: NOW }
    );
    return r.evidence.map((e) => ({ ...e, section: sectionOf(e.cite) }));
  };
  type Line = Awaited<ReturnType<typeof ask>>[number];
  const linesIn = (lines: Line[], section: string) => lines.filter((l) => l.section === section);
  /** Each line of a section with the words of others back in its slots, which the chat fences. */
  const textsIn = (lines: Line[], section: string) => linesIn(lines, section).map(withTheirWords);
  /** Each section once, in the order its first line was packed. */
  const order = (lines: Line[]) => [...new Set(lines.map((l) => l.section))];
  const size = (texts: string[]) => texts.reduce((n, t) => n + t.length, 0);
  /** The lines outside the sections with budgets of their own: the list and the day. */
  const rest = (lines: Line[]) =>
    lines.filter((l) => l.section !== 'list' && l.section !== 'day' && l.section !== 'apps');

  /**
   * A budget with room for the belief, three nearest-memory lines and less than the shortest list
   * line beside them: memory packed first leaves the list no room, the list packed first fits whole.
   */
  const tightBudget = (all: Line[]) => {
    const hit = textsIn(all, 'memory')[0].length;
    const shortest = Math.min(...linesIn(all, 'list').map(roomOf));
    return size(textsIn(all, 'believes')) + 3 * hit + shortest - 1;
  };

  before(async () => {
    const mem = await memory();
    // A belief packs between the day and the rest, so a list placed anywhere but right after the
    // day would show.
    await seedBeliefs([
      {
        id: 'uuli.topics:wheels',
        statement: 'Into wheel building',
        about: [],
        kind: 'interest',
        confidence: 'medium',
        status: 'heard',
        evidence: [],
        since: '2026-10-01T00:00:00.000Z',
        lastConfirmed: '2026-11-01T00:00:00.000Z',
        receipts: [],
        by: 'uuli.topics',
        // Held beliefs come back nearest first, however far, so any vector finds it.
        embedding: Array.from({ length: DIM }, (_, j) => (j === DIM - 1 - HITS ? 1 : 0))
      }
    ]);
    for (const [id, kind, title] of [
      ['k:brompton', 'ask', 'Customer wants their Brompton back by Saturday'],
      ['k:script', 'promise', 'Send Hana the sponsor read script']
    ])
      await mem.db.query(`insert into keepers (id, kind, title, who) values ($1, $2, $3, 'Hana')`, [
        id,
        kind,
        title
      ]);
    // Long lines of the same length, enough to fill any budget the tests use many times over.
    await mem.upsertNodes(
      Array.from({ length: HITS }, (_, i) => ({
        id: `n:session-${i}`,
        type: 'item' as const,
        kind: 'agent-project',
        label: `Workshop project ${i}`,
        text: `2 coding sessions in the workshop repo. ${'Notes about wheels and spokes. '.repeat(8)}`,
        weight: 1,
        embedding: near(DIM - 2 - i)
      }))
    );
    // One moment today, so the day question has a day.
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail) values ('m:shop', $1, 'browser', 'Safari', 'visit', 'Spoke tension chart', 'example.com')`,
      [new Date(2026, 10, 20, 10, 0).toISOString()]
    );
  });

  test('a question about what they owe packs the list before the nearest memory', async () => {
    const all = await ask(OWE_QUESTION, 1e9);
    const sections = order(all);
    assert.equal(textsIn(all, 'believes').length, 1);
    assert.ok(
      sections.indexOf('list') >= 0 && sections.indexOf('list') < sections.indexOf('memory'),
      sections.join(', ')
    );
    assert.equal(textsIn(all, 'memory').length, HITS);
  });

  test('a claim formed twice in the same words goes once', async () => {
    const mem = await memory();
    await seedBeliefs([
      {
        id: 'uuli.reveal:wheels-again',
        statement: 'Into wheel building',
        about: [],
        kind: 'interest',
        confidence: 'medium',
        status: 'heard',
        evidence: [],
        since: '2026-10-01T00:00:00.000Z',
        lastConfirmed: '2026-11-01T00:00:00.000Z',
        receipts: [],
        by: 'uuli.reveal',
        embedding: Array.from({ length: DIM }, (_, j) => (j === DIM - 1 - HITS ? 1 : 0))
      }
    ]);
    try {
      const all = await ask(OTHER_QUESTION, 1e9);
      assert.equal(
        textsIn(all, 'believes').filter((t) => t.startsWith('Into wheel building')).length,
        1
      );
    } finally {
      await mem.db.query(`delete from claims where handle = 'uuli.reveal:wheels-again'`);
    }
  });

  test('a question about what they owe keeps every list line when the nearest memory overflows the budget', async () => {
    const all = await ask(OWE_QUESTION, 1e9);
    const list = textsIn(all, 'list');
    // Two items, each under its place's heading: the ask waiting on the user in Now, the promise
    // under Can wait.
    assert.equal(list.length, 4);
    assert.ok(size(textsIn(all, 'memory')) > tightBudget(all), 'the hits alone pass the budget');
    const packed = await ask(OWE_QUESTION, tightBudget(all));
    assert.deepEqual(textsIn(packed, 'list'), list);
    assert.ok(list.some((t) => t.includes('Brompton')));
    // Hana's title is her words: never in the line, only apart for the fence, with who wrote it.
    const brompton = linesIn(all, 'list').find((l) => l.theirs?.length);
    assert.doesNotMatch(brompton?.text ?? '', /Brompton/);
    // Fenced, her title goes bare in its slot after `: `, as it stood in the line.
    assert.deepEqual(brompton?.theirs, [
      { who: 'Hana', words: 'Customer wants their Brompton back by Saturday', quoted: false }
    ]);
    // The list and the day have budgets of their own: the rest still fits the one asked for.
    assert.ok(size(rest(packed).map((l) => l.text)) <= tightBudget(all));
  });

  test('a question about what people want or need from them packs the list first, so a full budget still carries it', async () => {
    for (const question of [
      'What do people need from me this week?',
      'what do people want from me this week?'
    ]) {
      const all = await ask(question, 1e9);
      const sections = order(all);
      assert.ok(sections.indexOf('list') < sections.indexOf('memory'), sections.join(', '));
      const packed = await ask(question, tightBudget(all));
      assert.deepEqual(textsIn(packed, 'list'), textsIn(all, 'list'), question);
    }
  });

  test('a question about what is going on at home, in their life or this week packs the list first, and so does one about anything else', async () => {
    for (const question of [
      "what's going on at home this week?",
      'What is happening in my life?',
      "what's going on this week?"
    ]) {
      const all = await ask(question, 1e9);
      const sections = order(all);
      assert.ok(sections.indexOf('list') < sections.indexOf('memory'), sections.join(', '));
      const packed = await ask(question, tightBudget(all));
      assert.deepEqual(textsIn(packed, 'list'), textsIn(all, 'list'), question);
    }
    const sections = order(await ask("What's going on with the wheels?", 1e9));
    assert.ok(sections.indexOf('list') < sections.indexOf('memory'), sections.join(', '));
  });

  test('a question about what they said about a weekday packs the list first, where what they were told or asked sits', async () => {
    const sections = order(await ask('what did I tell Hana about Saturday?', 1e9));
    assert.ok(sections.indexOf('list') < sections.indexOf('memory'), sections.join(', '));
  });

  test('a question that weighs a choice packs the list first, so a full budget still carries the promises it could break', async () => {
    for (const question of [
      'should i take on another wheel build?',
      'help me decide: new rims or a full rebuild?'
    ]) {
      const all = await ask(question, 1e9);
      const sections = order(all);
      assert.ok(sections.indexOf('list') < sections.indexOf('memory'), sections.join(', '));
      const packed = await ask(question, tightBudget(all));
      assert.deepEqual(textsIn(packed, 'list'), textsIn(all, 'list'), question);
      assert.ok(size(rest(packed).map((l) => l.text)) <= tightBudget(all), question);
    }
  });

  test('a list cut counts its items, not their headings, and says where the items left out sit', async () => {
    const all = await ask(OWE_QUESTION, 1e9);
    const list = textsIn(all, 'list');
    // The list's own room is twice the budget: room for the first heading and the first item, so
    // the second item, under its own heading, is cut.
    const [heading, first] = linesIn(all, 'list');
    const budget = Math.ceil((roomOf(heading) + roomOf(first)) / 2);
    const r = await recall(
      { question: OWE_QUESTION, purpose: 'chat', budget },
      { gate: await openGate('chat'), now: NOW }
    );
    assert.deepEqual(omittedLines(r.omitted.filter((o) => o.section === 'list')), [
      `Their list: 1 of 2 items sent (no room); left out, last in its order: 1 under ${list[2].replace(/:$/, '')}`
    ]);
  });

  test('a question without the list words still carries the whole list, since it has a budget of its own', async () => {
    const all = await ask(OTHER_QUESTION, 1e9);
    const packed = await ask(OTHER_QUESTION, tightBudget(all));
    assert.equal(textsIn(packed, 'memory').length, 3);
    assert.deepEqual(textsIn(packed, 'list'), textsIn(all, 'list'));
  });

  test('a day question with list words keeps the day first, then the list', async () => {
    const all = await ask(DAY_QUESTION, 1e9);
    assert.deepEqual(order(all).slice(0, 2), ['day', 'list'], order(all).join(', '));
    const firstOther = all.findIndex((l) => l.section !== 'day' && l.section !== 'list');
    assert.equal(
      all.slice(0, firstOther).filter((l) => l.section === 'list').length,
      textsIn(all, 'list').length,
      'every list line follows the day, before anything else'
    );
  });
});

describe("recall's topics in a window", () => {
  // Recall's topics in a window. A topic whose months touch the question's window gets one line that
  // says what it is about, with its room set aside, so neither a full budget nor its rank in meaning
  // decides whether it is sent. Hand-made vectors through the stand-in embedder; no model.
  before(emptyMemory);

  const QUESTION = 'What am I into lately?';
  // The question points along axis 0; anything else the stand-in is asked gets axis 1.
  const fakeEmbedder = async (texts: string[]) =>
    texts.map((t) => (t === QUESTION ? axis(0) : axis(1)));

  before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));
  beforeEach(async () => {
    await (await memory()).db.query('delete from nodes');
  });

  // Friday 20 November 2026, 3 pm, local time: "lately" is the 30 days before.
  const NOW = new Date(2026, 10, 20, 15, 0);
  type Line = { cite: string; text: string };

  /** A topic seen in November 2026, with the sentence the topic stage writes. */
  const topic = (
    id: string,
    words: string[],
    examples: string[],
    weight: number,
    last: string
  ) => ({
    id: `t:${id}`,
    type: 'topic' as const,
    label: words.slice(0, 3).join(', '),
    text: `${words.join(', ')}. ${weight} pages. For example: ${examples.join('; ')}`,
    tokens: words,
    weight,
    embedding: axis(5),
    facts: { months: JSON.stringify({ '2026-11': weight }), last }
  });

  const BREAD = topic(
    'bread',
    ['good', 'hydration'],
    ['The Perfect Loaf: high hydration', 'Sourdough hydration calculator', 'Messages message'],
    6,
    '2026-11-19T09:00:00.000Z'
  );

  /** Notes nearer the question than any topic; each line is `chars` plus 9 long ("Note 07: "). */
  const notes = (n: number, chars: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `item:${i}`,
      type: 'item' as const,
      kind: 'note',
      label: `Note ${String(i).padStart(2, '0')}`,
      text: `a note about the studio ${'x'.repeat(chars)}`.slice(0, chars),
      weight: 1,
      embedding: axis(0).map((x, j) => (j === 0 ? 0.6 : j === 10 + i ? 0.8 : x))
    }));

  /** "Lately", as the caller gives it: the 30 days before `now`, from local midnight. */
  const lately = (now: Date) => ({
    from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30).toISOString(),
    to: now.toISOString()
  });

  const ask = async (budget: number = RECALL_BUDGET.chat) =>
    (
      await recall(
        { question: QUESTION, purpose: 'chat', budget, when: lately(NOW) },
        { gate: await openGate('chat'), now: NOW }
      )
    ).evidence as Line[];

  const day = (d: number) => `2026-11-${String(d).padStart(2, '0')}T09:00:00.000Z`;

  test('a topic in the window says what it is about when only an example names it', async () => {
    await (await memory()).upsertNodes([BREAD, ...notes(30, 20)]);
    const evidence = await ask();
    assert.equal(
      evidence.some((e) => e.cite === 'node:t:bread'),
      false,
      'not a meaning hit'
    );
    const line = evidence.find((e) => e.cite === 'topic:t:bread');
    assert.match(line?.text ?? '', /sourdough/i, `the topic's line: ${line?.text}`);
  });

  test("a topic first seen this local month is in the window at 00:30 on the month's first day, east of Greenwich too", async () => {
    const was = process.env.TZ;
    // Kiritimati, 14 hours ahead: 00:30 on 1 August is still 31 July in Greenwich.
    process.env.TZ = 'Pacific/Kiritimati';
    try {
      await (
        await memory()
      ).upsertNodes([
        {
          ...BREAD,
          facts: { months: JSON.stringify({ '2026-08': 6 }), last: '2026-07-31T10:10:00.000Z' }
        }
      ]);
      const now = new Date(2026, 7, 1, 0, 30);
      const evidence = (
        await recall(
          { question: QUESTION, purpose: 'chat', budget: RECALL_BUDGET.chat, when: lately(now) },
          { gate: await openGate('chat'), now }
        )
      ).evidence as Line[];
      assert.ok(
        evidence.some((e) => e.cite === 'topic:t:bread'),
        evidence.map((e) => e.cite).join(', ')
      );
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });

  test('a window topic reaches the AI when nearer memory fills the budget', async () => {
    // 24 meaning hits of 166 characters leave 16 of the 4,000 when the topics' turn comes.
    await (await memory()).upsertNodes([BREAD, ...notes(30, 157)]);
    const evidence = await ask();
    const used = evidence.reduce((n, e) => n + e.text.length, 0);
    const line = evidence.find((e) => e.cite === 'topic:t:bread');
    assert.match(line?.text ?? '', /sourdough/i, `the topic's line: ${line?.text}; ${used} used`);
  });

  test('a window topic that is also a meaning hit is sent once, on its window line', async () => {
    await (await memory()).upsertNodes([{ ...BREAD, embedding: axis(0) }, ...notes(5, 20)]);
    const lines = (await ask()).filter((e) => e.cite.endsWith(':t:bread'));
    assert.deepEqual(
      lines.map((e) => e.cite),
      ['topic:t:bread'],
      `lines about the topic: ${JSON.stringify(lines)}`
    );
  });

  test('a window names at most five topics, heaviest first, the latest first among equals', async () => {
    await (
      await memory()
    ).upsertNodes([
      topic('a', ['alpha'], ['Alpha'], 6, day(2)),
      topic('b', ['bravo'], ['Bravo'], 5, day(3)),
      topic('c', ['charlie'], ['Charlie'], 5, day(9)),
      topic('d', ['delta'], ['Delta'], 5, day(5)),
      topic('e', ['echo'], ['Echo'], 5, day(1)),
      topic('f', ['foxtrot'], ['Foxtrot'], 5, day(7)),
      topic('g', ['golf'], ['Golf'], 4, day(19))
    ]);
    const window = (await ask()).filter((e) => e.cite.startsWith('topic:')).map((e) => e.cite);
    assert.deepEqual(window, ['topic:t:a', 'topic:t:c', 'topic:t:f', 'topic:t:d', 'topic:t:b']);
  });

  test('a small budget names fewer window topics: one line in 1,000 characters, none in 700', async () => {
    // A window may take what the user's own words may, a quarter: 250 characters hold one whole
    // window line, 175 hold none.
    await (
      await memory()
    ).upsertNodes([
      topic('a', ['alpha'], ['Alpha'], 6, day(2)),
      topic('b', ['bravo'], ['Bravo'], 5, day(3)),
      topic('c', ['charlie'], ['Charlie'], 4, day(9))
    ]);
    const windowCites = async (budget: number) =>
      (await ask(budget)).filter((e) => e.cite.startsWith('topic:')).map((e) => e.cite);
    assert.deepEqual(await windowCites(1_000), ['topic:t:a']);
    assert.deepEqual(await windowCites(700), []);
  });

  test('a window topic sends six of its keywords, as its sentence does, not a seventh or eighth', async () => {
    const words = ['kiln', 'glaze', 'stoneware', 'throwing', 'wheel', 'bisque', 'slip', 'trimming'];
    const text = topicText({
      id: 't:pottery',
      sources: ['browser'],
      kinds: ['page'],
      size: 5,
      weight: 5,
      keywords: words,
      examples: ['Glaze recipes'],
      months: { '2026-11': 5 },
      hours: {},
      members: []
    });
    await (await memory()).upsertNodes([{ ...topic('pottery', words, [], 5, day(12)), text }]);
    const line = (await ask()).find((e) => e.cite === 'topic:t:pottery')?.text ?? '';
    for (const word of words.slice(0, 6)) assert.match(line, new RegExp(word), line);
    for (const word of words.slice(6)) assert.doesNotMatch(line, new RegExp(word), line);
  });

  test('a never-say phrase only in the cut-off part of a sentence is not sent, and the line still is', async () => {
    const mem = await memory();
    const examples = [
      'A long first example about the pottery studio, its glazes, its kilns and the evening classes',
      'A second example about the shelves of greenware waiting for a firing',
      'Ravenmoor'
    ];
    const ceramics = topic('ceramics', ['ceramics', 'studio'], examples, 5, day(14));
    assert.ok(ceramics.text.toLowerCase().indexOf('ravenmoor') > 160, ceramics.text);
    await mem.upsertNodes([ceramics]);
    // The rule's meaning is far from the topic's stored vector (axis 5), so only its word could
    // hold the line back.
    await mem.saveGuardrail(
      {
        id: 'own:ravenmoor',
        kind: 'never_say',
        phrase: 'ravenmoor',
        category: 'location',
        builtin: false,
        enabled: true
      },
      axis(9)
    );
    try {
      const line = (await ask()).find((e) => e.cite === 'topic:t:ceramics')?.text;
      assert.ok(line, 'the window line is sent');
      assert.doesNotMatch(line, /ravenmoor/i);
    } finally {
      await mem.deleteGuardrail('own:ravenmoor');
    }
  });
});

describe("recall's meaning floor", () => {
  // A memory only loosely near the question in meaning is not sent, one close enough is, and a
  // word the question names is sent however far its meaning is. Hand-made vectors through the
  // stand-in embedder; every name is made up.
  before(emptyMemory);

  // The question is one direction; each memory sits at a set closeness to it.
  const QUESTION = 'what should I cook tonight';
  const near = (closeness: number, along: number) =>
    Array.from({ length: DIM }, (_, i) =>
      i === 0 ? closeness : i === along ? Math.sqrt(1 - closeness ** 2) : 0
    );
  before(async () =>
    (await import('@uuli/models')).useEmbedder(async (texts) =>
      texts.map((t) => (t === QUESTION ? near(1, 1) : near(0, 383)))
    )
  );

  // Friday 20 November 2026, 3 pm, local time: the clock the question's "tonight" is read on.
  const NOW = new Date(2026, 10, 20, 15, 0);

  test('a hit under the floor is not sent; one at or above it is, and a named word always is', async () => {
    assert.equal(RELEVANT, 0.52);
    await (
      await memory()
    ).upsertNodes([
      {
        id: 'n:close',
        type: 'item',
        kind: 'document',
        label: 'Lentil soup',
        text: 'Lentil soup',
        weight: 5,
        embedding: near(0.6, 10)
      },
      {
        id: 'n:loose',
        type: 'item',
        kind: 'website',
        label: 'Synth mix',
        text: 'Synth mix',
        weight: 5,
        embedding: near(0.5, 11)
      },
      {
        id: 'n:named',
        type: 'item',
        kind: 'document',
        label: 'Tonight plan',
        text: 'Tonight plan',
        weight: 5,
        embedding: near(0.1, 12)
      }
    ]);
    const r = await recall(
      { question: QUESTION, purpose: 'chat', budget: 1e9 },
      { gate: await openGate('chat'), now: NOW }
    );
    const sent = r.evidence.map((e) => e.text).join('\n');
    assert.match(sent, /Lentil soup/);
    assert.doesNotMatch(sent, /Synth mix/);
    assert.match(sent, /Tonight plan/, 'the question names "tonight"');
  });
});

describe("the reveal's headline beside the beliefs", () => {
  // A local reveal's headline is its first observations joined, and each observation is also a
  // belief, so the headline would say a belief twice. Every name is made up.
  before(emptyMemory);

  test('a headline that only says what a belief sent beside it says is not sent again', async () => {
    const mem = await memory();
    const said = 'You work with AI agents every day.';
    await mem.saveReveal('reveal-agents', 'run-agents', {
      headline: said,
      observations: [],
      questions: [],
      withheld: [],
      createdAt: '2026-11-19T00:00:00.000Z'
    } as unknown as Reveal);
    await seedBeliefs([
      belief({ id: 'uuli.reveal:agents', statement: said, by: 'uuli.reveal', embedding: axis(300) })
    ]);
    await formHeadline({ headline: said }, new Date('2026-11-19T00:00:00.000Z'));
    pinned.set('how do I work', axis(300));
    const lines = (await ask('how do I work', 1e9)).evidence.filter((e) => e.text.includes(said));
    assert.deepEqual(
      lines.map((e) => e.cite),
      [await citeFor('uuli.reveal:agents')],
      lines.map((e) => `${e.cite} ${e.text}`).join('\n')
    );
  });
});
