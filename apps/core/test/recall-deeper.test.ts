import assert from 'node:assert/strict';
import { calendarFromNodes, citeFor, claimFor, seedBeliefs, type SeedLine } from './claims-seed.ts';
import { after, afterEach, before, describe, mock, test, type TestContext } from 'node:test';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { dayOf, type Reveal } from '@uuli/contract';
import { DIM, axis } from './fake-embed.ts';

// App time reads only the history a row keeps.
useThrowawayHome('recall-deeper', { closeMemory: true });
import { beforeEach as beforeAiCase } from 'node:test';
beforeAiCase(async () => {
  await (
    await (await import('@uuli/memory')).memory()
  ).mergeSetting('access', { aiReadsText: true });
});

// A stand-in for the embedding model. A test pins a text's vector in `pinned`; any other text
// gets its own direction, past the first ten, which the tests keep for vectors they build.
/** A unit vector whose cosine with `axis(i)` is `cos`, the rest of it along `axis(j)`. */
const toward = (i: number, j: number, cos: number) =>
  axis(i).map((x, k) => x * cos + (k === j ? Math.sqrt(1 - cos * cos) : 0));
const pinned = new Map<string, number[]>();
let nextAxis = 10;
const fakeEmbedder = async (texts: string[]) =>
  texts.map((t) => {
    if (!pinned.has(t)) pinned.set(t, axis(nextAxis++));
    return pinned.get(t)!;
  });

const { memory } = await import('@uuli/memory');
const { recall, CARES_SHARE } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { RECALL_BUDGET, TOLD_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { GUESS_MARK } = await import('../src/lib/server/picture/guess.ts');
/**
 * A line a chat heard and the user never confirmed, as recall sends it in the AI's restatement, or
 * as the connected AI hears it in any words: marked as Uuli's guess.
 */
const heard = (words: string) => `They told Uuli: ${words} ${GUESS_MARK}`;
/** The same line as a chat sends it in the user's own quote: theirs, unmarked. */
const theirs = (quote: string) => `They told Uuli: ${quote}`;
const { LEARNED_BY, confirmLearned, removeTold } = await import('../src/lib/server/learned.ts');
const { learnedSeed } = await import('./taught-seed.ts');
const { deleteChat } = await import('../src/lib/server/chats.ts');
const { correctAnswer } = await import('../src/lib/server/corrections.ts');
const { lineAs } = await import('../src/lib/server/watch/extract.ts');
const { answer, keep } = await import('../src/lib/server/watch/keepers.ts');
const { addCare } = await import('../src/lib/server/cares/store.ts');
const { cite, roomOf, sectionOf } = await import('../src/lib/server/recall/prompt.ts');
const { revealPrompt } = await import('../src/lib/server/think.ts');
const { mirrorPrompt } = await import('../src/lib/server/mirror.ts');
const { APP_TIME_LIMITS } = await import('../src/lib/server/apptime/context.ts');
const { dayContext, withTheirWords } = await import('../src/lib/server/watch/context.ts');
/** A day block as one text, others' words inline, as the budget counts them. */
const textOf = (b: { heading: string; hours: { text: string; theirs?: never[] | object[] }[] }) =>
  [
    b.heading,
    ...b.hours.map((h) => `- ${withTheirWords(h as Parameters<typeof withTheirWords>[0])}`)
  ].join('\n');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

// Friday 20 November 2026, 3 pm, local time.
const NOW = new Date(2026, 10, 20, 15, 0);
const DAY_MS = 86_400_000;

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

test('about brings what the named things connect to, never what shares their bucket', async () => {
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
    },
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `item:shelf-${i}`,
      type: 'item' as const,
      kind: 'file',
      label: `Shelf note ${String(i).padStart(2, '0')}`,
      text: 'a file in the same bucket',
      weight: 100
    }))
  ]);
  await mem.upsertEdges([
    { from: 'e:halden', to: 'e:p-marco', kind: 'mentions', weight: 1 },
    ...Array.from({ length: 20 }, (_, i) => ({
      from: `item:shelf-${i}`,
      to: 'e:p-marco',
      kind: 'in-bucket',
      weight: 5
    }))
  ]);
  // The user's own promise to Marco, so its title is theirs, then done: the open list never
  // carries it, so only the walk from Marco can.
  const promise = lineAs(
    {
      id: 'imessage:901',
      app: 'Messages',
      conversation: 'chat-marco',
      conversationName: 'Marco',
      group: false,
      at: new Date(NOW.getTime() - 3 * DAY_MS).toISOString(),
      fromMe: true,
      sender: 'Me',
      text: "I'll send the moodboard tomorrow"
    },
    'promise',
    'you said you would'
  );
  const id = await keep(mem.db, promise, undefined, NOW);
  assert.ok(id, 'the promise is kept');
  await answer(mem.db, id, 'done');

  const ask = async (about?: string[], withText = true) =>
    recall(
      { question: "What's open?", about, purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW, withText }
    );
  const withAbout = texts(await ask(['e:p-marco']));
  assert.match(withAbout, /moodboard/);
  assert.match(withAbout, /Halden: the studio rebrand/);
  assert.doesNotMatch(withAbout, /Shelf note/);
  // Over MCP, with other people's words kept out, the user's own promise still goes by its title.
  assert.match(texts(await ask(['e:p-marco'], false)), /moodboard/);
  assert.doesNotMatch(texts(await ask()), /moodboard/);
});

test("a connected AI and a chat both hear learned lines, the one the user did not confirm marked as Uuli's guess", async () => {
  const mem = await memory();
  pinned.set('What do I eat?', axis(1));
  await seedBeliefs([
    belief({
      id: 'b:learned-heard',
      statement: "You're vegetarian",
      status: 'heard',
      by: LEARNED_BY,
      embedding: axis(1)
    }),
    belief({
      id: 'b:learned-confirmed',
      statement: 'You drink oat milk',
      status: 'confirmed',
      by: LEARNED_BY,
      embedding: axis(1)
    })
  ]);
  for (const purpose of ['mcp:search_thoughts', 'chat'] as const) {
    const r = await recall(
      { question: 'What do I eat?', purpose, budget: RECALL_BUDGET.chat },
      { gate: await openGate(purpose), now: NOW, withText: purpose === 'chat' }
    );
    const refs = r.evidence.flatMap((e) => e.refs ?? []);
    for (const id of ['b:learned-confirmed', 'b:learned-heard'])
      assert.ok(refs.includes(`claim:${claimFor(id)}`), `${purpose}: ${id}`);
    const lines = r.evidence.map((e) => ageless(e.text));
    assert.ok(lines.includes(heard("You're vegetarian")), purpose);
    assert.ok(lines.includes('They told Uuli: You drink oat milk'), purpose);
  }
});

/** Teaches one line as a chat would, its statement's and quote's vector pinned; returns its id. */
async function teach(statement: string, quote: string, chat: string, vector: number[]) {
  pinned.set(statement, vector);
  pinned.set(quote, vector);
  const [line] = await learnedSeed([{ statement, kind: 'habit', quote }], {
    chat,
    message: `${chat}:m`,
    text: quote
  });
  assert.ok(line, `"${statement}" is learned`);
  return line.id;
}

/** "That's wrong" on an answer that rested on `id`, with `words` as near it as `vector` is. */
async function sayWrong(id: string, words: string, vector: number[]) {
  const mem = await memory();
  await mem.db.query(`insert into chats (id, title) values ($1, 'A chat')`, [`${id}:chat`]);
  // The answer cited the line's claim, by id: That's wrong replaces it.
  const { claimByHandle } = await import('../src/lib/server/truth/bind.ts');
  const claim = await claimByHandle(id);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text, cites, refs)
     values ($1, $2, 'uuli', 'An answer.', $3::jsonb, $4::jsonb)`,
    [`${id}:answer`, `${id}:chat`, JSON.stringify([id]), JSON.stringify([`claim:${claim?.id}`])]
  );
  pinned.set(words, vector);
  await correctAnswer(`${id}:answer`, words);
  // The line's claim no longer stands: the user's words replaced it.
  const { standing } = await import('../src/lib/server/truth/now.ts');
  assert.equal((await standing({ handles: [id], sources: [LEARNED_BY] })).length, 0);
}

/** Deletes every line of what the user told Uuli, so a test of the told cap counts only its own. */
async function clearTold() {
  await (await memory()).db.query(`delete from claims`);
}

/** A told line without how long ago it was said ("They told Uuli (today): ..."). */
const ageless = (text: string) => text.replace(/^They told Uuli \([^)]+\): /, 'They told Uuli: ');

const chatEvidence = async (question: string, when?: { from: string; to: string }) =>
  (
    await recall(
      { question, ...(when ? { when } : {}), purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW }
    )
  ).evidence.map((e) => ageless(e.text));

test('a learned line reaches a chat answer ahead of reveal claims nearer the question', async () => {
  const mem = await memory();
  const question = 'What do I put in my coffee?';
  pinned.set(question, axis(2));
  await seedBeliefs(
    Array.from({ length: 8 }, (_, i) =>
      belief({ id: `b:coffee-${i}`, statement: `You visit coffee shop ${i}`, embedding: axis(2) })
    )
  );
  const quote = 'I take oat milk in my coffee';
  await teach('You take oat milk in your coffee', quote, 'c:coffee', toward(2, 3, 0.8));

  const lines = await chatEvidence(question);
  const told = lines.indexOf(heard('You take oat milk in your coffee'));
  assert.ok(told >= 0, 'the learned line is in the evidence');
  const claims = lines.flatMap((t, i) => (t.startsWith('You visit coffee shop') ? [i] : []));
  assert.ok(claims.length, 'the reveal claims are sent too');
  assert.ok(
    claims.every((i) => i > told),
    'the learned line comes before every claim'
  );
});

test('a learned line the user removed is never in the evidence, and one whose chat they deleted still is', async () => {
  const question = 'What do I do at dawn?';
  pinned.set(question, axis(5));
  const rowing = 'I row on the canal at dawn';
  const maps = 'I collect old maps at dawn';
  const rowingId = await teach('You row on the canal at dawn', rowing, 'c:row', axis(5));
  await teach('You collect old maps at dawn', maps, 'c:maps', toward(5, 3, 0.9));
  const before = await chatEvidence(question);
  assert.ok(before.includes(heard('You row on the canal at dawn')));
  assert.ok(before.includes(heard('You collect old maps at dawn')));

  assert.equal(await removeTold([rowingId]), 'removed');
  await deleteChat('c:maps');
  const after = await chatEvidence(question);
  assert.ok(!after.join('\n').includes('canal'));
  assert.ok(after.includes(heard('You collect old maps at dawn')));
});

test('a learned line the user said is wrong goes as their correction, never as theirs', async () => {
  const mem = await memory();
  const question = 'When is my book club?';
  pinned.set(question, axis(6));
  const statement = 'You run a book club on Tuesdays';
  const quote = 'I run a book club on Tuesdays';
  const id = await teach(statement, quote, 'c:books', axis(6));
  const words = 'I left the book club in May';
  await sayWrong(id, words, axis(6));

  const lines = await chatEvidence(question);
  assert.ok(!lines.some((t) => t.includes(statement)));
  assert.ok(lines.some((t) => /^They told Uuli( \([^)]*\))?: /.test(t) && t.endsWith(words)));
  assert.ok(!lines.some((t) => t.includes(quote)), 'their first words are not sent');
  assert.ok(!lines.some((t) => t.startsWith(`They told Uuli: ${statement}`)));
});

test('a full told budget keeps every correction first, then the nearest learned lines, and the window topics still fit', async () => {
  await clearTold();
  const mem = await memory();
  const question = 'What was I into in March?';
  pinned.set(question, axis(7));
  const march = { from: '2026-03-01T00:00:00.000Z', to: '2026-03-31T23:59:59.999Z' };
  // Fifty lines of about 80 characters, alternately learned and their own words, each a little
  // farther from the question than the one before: more than a chat's told budget.
  const theirWords: string[] = [];
  const learned: string[] = [];
  for (let k = 0; k < 50; k++) {
    const vector = toward(7, 8, 0.98 - 0.03 * k);
    if (k % 2) {
      const words = `I stopped going to the pottery class number ${k} on the far side of town`;
      await seedBeliefs([
        belief({
          id: `b:told-${k}`,
          statement: words,
          status: 'confirmed',
          by: 'you',
          yourWords: words,
          embedding: vector
        })
      ]);
      theirWords.push(`They told Uuli: ${words}`);
    } else {
      const quote = `I walk the long river path number ${k} on most weekday evenings`;
      const statement = `You walk the long river path number ${k} on most weekday evenings`;
      await teach(statement, quote, `c:walk-${k}`, vector);
      learned.push(heard(statement));
    }
  }
  await mem.upsertNodes(
    ['kiln evenings at the studio', 'spring marathon training plan'].map((text, i) => ({
      id: `t:march-${i}`,
      type: 'topic' as const,
      label: text,
      text,
      tokens: text.split(' '),
      category: 'body',
      facts: { months: JSON.stringify({ '2026-03': 4 }), last: '2026-03-20' }
    }))
  );

  const lines = await chatEvidence(question, march);
  const order = [...theirWords, ...learned];
  const sent = lines.filter((t) => order.includes(t));
  assert.ok(sent.length > theirWords.length, 'learned lines fill the room left');
  assert.ok(sent.length < order.length, 'the cap holds some back');
  assert.deepEqual(
    sent,
    order.slice(0, sent.length),
    'their words first, then the nearest learned'
  );
  assert.ok(lines.includes('kiln evenings at the studio (last 2026-03-20)'));
  assert.ok(lines.includes('spring marathon training plan (last 2026-03-20)'));
});

test('a learned line Uuli no longer holds true is never sent, not even for a question about change', async () => {
  const mem = await memory();
  const plain = 'Where do I climb?';
  const changed = 'What changed in the last month?';
  pinned.set(plain, axis(9));
  pinned.set(changed, axis(9));
  const statement = 'You climb at the quarry wall';
  const quote = 'I climb at the quarry wall';
  const id = await teach(statement, quote, 'c:climb', axis(9));
  // The line ends: its claim no longer stands.
  const { apply } = await import('../src/lib/server/truth/apply.ts');
  const [line] = await (await memory()).claims({ handles: [id], statuses: ['standing'] });
  assert.ok((await apply('test', [{ op: 'end', target: line.id }])).change);

  for (const question of [plain, changed]) {
    const lines = await chatEvidence(question);
    assert.ok(!lines.some((t) => t.includes('quarry')), `not held true now: ${question}`);
  }
});

test('with no question, a correction older than eighty learned lines still reaches a connected AI', async () => {
  await clearTold();
  const mem = await memory();
  const words = 'I no longer keep bees on the roof';
  await seedBeliefs([
    belief({
      id: 'b:bees',
      statement: words,
      status: 'confirmed',
      by: 'you',
      yourWords: words,
      lastConfirmed: '2026-10-01T00:00:00.000Z',
      embedding: axis(3)
    })
  ]);
  const learned: string[] = [];
  for (let k = 0; k < 80; k++) {
    const quote = `I swim forty lengths in lane ${k}`;
    const statement = `You swim forty lengths in lane ${k} each morning`;
    const id = await teach(statement, quote, `c:swim-${k}`, axis(4));
    assert.deepEqual(await confirmLearned(id), { status: 'confirmed', was: 'heard' });
    learned.push(`They told Uuli: ${statement}`);
  }

  const lines = (
    await recall(
      { purpose: 'mcp:who_am_i', budget: RECALL_BUDGET.mcp },
      { gate: await openGate('mcp:who_am_i'), now: NOW, withText: false }
    )
  ).evidence.map((e) => ageless(e.text));
  assert.ok(
    lines.some((t) => /^They told Uuli( \([^)]*\))?: /.test(t) && t.endsWith(words)),
    'the correction is sent'
  );
  const sent = lines.filter((t) => learned.includes(t)).length;
  assert.ok(sent > 0 && sent < learned.length, 'learned lines fill the rest of the cap');
});

test('with a question, a far correction keeps the told room a nearer learned line would take', async () => {
  await clearTold();
  const mem = await memory();
  const question = 'Do I still play music?';
  pinned.set(question, axis(8));
  // One line long enough that the told budget has room for it and nothing else.
  const words = 'I stopped playing in the quartet and sold the cello.'.padEnd(
    Math.min(TOLD_BUDGET.chat, RECALL_BUDGET.chat) - 60,
    ' I sold the bow too.'
  );
  await seedBeliefs([
    belief({
      id: 'b:cello',
      statement: words,
      status: 'confirmed',
      by: 'you',
      yourWords: words,
      embedding: toward(8, 9, 0.2)
    })
  ]);
  const statement = 'You play the cello in a quartet on Sundays';
  const quote = 'I play the cello in a quartet on Sundays';
  await teach(statement, quote, 'c:cello', axis(8));

  const lines = await chatEvidence(question);
  assert.ok(
    lines.some((t) => /^They told Uuli( \([^)]*\))?: /.test(t) && t.endsWith(words.trim())),
    'the correction is sent'
  );
  assert.ok(
    !lines.some((t) => t.includes(quote)) &&
      !lines.some((t) => t.startsWith(`They told Uuli: ${statement}`)),
    'the learned line has no room left'
  );
});

test('a learned line the user said is wrong keeps its place before newer, nearer learned lines', async () => {
  await clearTold();
  const question = 'Do I sing?';
  pinned.set(question, axis(5));
  const statement = 'You sing in a choir on Thursdays';
  const id = await teach(statement, 'I sing in a choir on Thursdays', 'c:choir', toward(5, 6, 0.5));
  const words = 'I left the choir last spring';
  await sayWrong(id, words, toward(5, 6, 0.5));
  const learned: string[] = [];
  // More than the told budget holds.
  for (let k = 0; k < 50; k++) {
    const quote = `I paint a watercolour of harbour scene ${k} at weekends`;
    const statement = `You paint a watercolour of harbour scene ${k} at weekends`;
    await teach(statement, quote, `c:paint-${k}`, toward(5, 6, 0.9));
    learned.push(heard(statement));
  }

  const lines = await chatEvidence(question);
  assert.ok(!lines.some((t) => t.includes(statement)), 'the correction is sent');
  assert.ok(
    lines.some((t) => /^They told Uuli( \([^)]*\))?: /.test(t) && t.endsWith(words)),
    'with their words'
  );
  const sent = lines.filter((t) => learned.includes(t)).length;
  assert.ok(sent > 0 && sent < learned.length, 'learned lines fill the rest of the cap');
});

/** Deletes every claim, so a test starts as the scan that first builds memory does. */
async function noClaims() {
  await (await memory()).db.query(`delete from claims`);
}

test('what they told Uuli comes before what matters to them in the evidence recall gives back', async () => {
  const mem = await memory();
  pinned.set('What do I eat?', axis(1));
  await seedBeliefs([
    belief({
      id: 'b:told-first',
      statement: 'You drink oat milk',
      status: 'confirmed',
      by: LEARNED_BY,
      embedding: axis(1)
    })
  ]);
  assert.ok((await addCare('Weekends are for family', NOW)).ok);
  const { evidence } = await recall(
    { question: 'What do I eat?', purpose: 'chat', budget: RECALL_BUDGET.chat },
    { gate: await openGate('chat'), now: NOW, withText: true }
  );
  // Read by cite, never by the prompt's text, whose headings fix the order whatever recall did.
  const told = evidence.findIndex((e) => e.cite === `told:${claimFor('b:told-first')}`);
  const cares = evidence.findIndex((e) => e.cite.startsWith(cite('cares')));
  assert.ok(
    told >= 0,
    `the told line is in the evidence: ${claimFor('b:told-first')} ${evidence.map((e) => e.cite + ' ' + e.text).join(' | ')}`
  );
  assert.ok(cares >= 0, 'the care is in the evidence');
  assert.ok(told < cares, `the told line (${told}) comes before the care (${cares})`);
  await mem.db.query(`delete from cares`);
});

describe('recall and corrections', () => {
  before(emptyMemory);

  // A stand-in for the embedding model. A test pins a text's vector in `pinned`; any other text gets
  // its own direction, past the first ten, which the tests keep for vectors they build.
  const pinned = new Map<string, number[]>();
  let nextAxis = 10;
  const fakeEmbedder = async (texts: string[]) =>
    texts.map((t) => {
      if (!pinned.has(t)) pinned.set(t, axis(nextAxis++));
      return pinned.get(t)!;
    });

  before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

  // Friday 20 November 2026, 3 pm, local time.
  const NOW = new Date(2026, 10, 20, 15, 0);
  const DAY_QUESTION = 'Tell me about my day';
  /** The room for what they told Uuli, and for what matters to them. */
  const CAP = Math.min(TOLD_BUDGET.chat, RECALL_BUDGET.chat);
  const CARES_CAP = RECALL_BUDGET.chat / 4;
  /** The list every test here reads: `before` keeps both open. */
  const SLIDE = { id: 'k:slide', title: 'Send the pricing slide' };
  const LOAVES = { id: 'k:loaves', title: 'Bring 30 loaves' };

  /** The user's own words as a line, `minutesAgo` before now. */
  function told(id: string, words: string, minutesAgo: number, embedding?: number[]): SeedLine {
    const at = new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
    return {
      id,
      statement: words,
      about: [],
      kind: 'fact',
      confidence: 'high',
      status: 'confirmed',
      evidence: [],
      since: at,
      lastConfirmed: at,
      yourWords: words,
      receipts: [],
      by: 'you',
      ...(embedding ? { embedding } : {})
    };
  }

  /**
   * Words whose line ("They told Uuli (today, 2:59 PM): ...", with when it was said, minutes
   * before 3 PM) is 95 characters: `FIT` fit the told budget, one more does not.
   */
  const LINE = 95;
  const FIT = Math.floor(CAP / LINE);
  const words = (i: number) =>
    `Correction ${String(i).padStart(2, '0')}: `.padEnd(
      LINE - 'They told Uuli (today, 2:59 PM): '.length,
      'x'
    );

  async function ask(question: string) {
    const r = await recall(
      { question, purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW }
    );
    return r.evidence.map((e) => ({ ...e, section: sectionOf(e.cite) }));
  }

  async function withCorrections<T>(rows: SeedLine[], run: () => Promise<T>): Promise<T> {
    const mem = await memory();
    await seedBeliefs(rows);
    try {
      return await run();
    } finally {
      await mem.db.query(`delete from claims`);
    }
  }

  before(async () => {
    const mem = await memory();
    for (const [hour, title] of [
      [9, 'Sourdough timings'],
      [11, 'Brand guidelines']
    ] as const)
      await mem.db.query(
        `insert into moments (id, at, source, app, kind, title, detail) values ($1, $2, 'browser', 'Safari', 'visit', $3, 'example.com')`,
        [`m:${hour}`, new Date(2026, 10, 20, hour, 0).toISOString(), title]
      );
    for (const { id, title } of [SLIDE, LOAVES])
      await mem.db.query(
        `insert into keepers (id, kind, title, who) values ($1, 'ask', $2, 'Marco')`,
        [id, title]
      );
  });

  test('corrections take at most their own budget, and the day and the list still pack', async () => {
    for (const n of [0, 1, FIT, FIT + 20]) {
      const rows = Array.from({ length: n }, (_, i) => told(`you:n${i}`, words(i), i));
      const lines = await withCorrections(rows, () => ask(DAY_QUESTION));
      const theirs = lines.filter((l) => l.section === 'told');
      assert.equal(theirs.length, Math.min(n, FIT), `${n} corrections`);
      assert.ok(
        theirs.reduce((sum, l) => sum + l.text.length, 0) <= CAP,
        `${n} corrections stay under the cap`
      );
      // The newest first: with no vectors, nothing is nearer the question than the rest.
      assert.deepEqual(
        theirs.map((l) => l.cite),
        await Promise.all(rows.slice(0, FIT).map((b) => citeFor(b.id))),
        `${n} corrections`
      );
      // The heading, the whole day and its two hours, in the day's own budget.
      assert.equal(lines.filter((l) => l.section === 'day').length, 4, `${n}: the day packs`);
      // Two items under their place's heading.
      assert.equal(lines.filter((l) => l.section === 'list').length, 3, `${n}: the list packs`);
    }
  });

  test('a correction that does not fit what is left of the cap ends the corrections there', async () => {
    const rows = [
      ...Array.from({ length: FIT + 1 }, (_, i) => told(`you:fit${i}`, words(i), i)),
      // Short enough for what the lines that fit leave, but older than the one that did not fit.
      told('you:short', 'ok', 60)
    ];
    const theirs = (await withCorrections(rows, () => ask(DAY_QUESTION))).filter(
      (l) => l.section === 'told'
    );
    assert.equal(theirs.length, FIT);
    const short = await citeFor('you:short');
    assert.ok(!theirs.some((l) => l.cite === short));
  });

  test('what they told Uuli and what matters to them each fill their own room, whatever the other took', async (t) => {
    const { addCare } = await import('../src/lib/server/cares/store.ts');
    const mem = await memory();
    // Fourteen cares of 280 characters, far more than a quarter of the budget.
    for (let i = 0; i < 14; i++) {
      const added = await addCare(
        `Care ${i}: quiet evenings for reading. `.padEnd(279, 'x') + '.',
        NOW
      );
      assert.ok(added.ok, `care ${i} is kept`);
    }
    // One correction more than fits: the rest fill what they told Uuli to its budget.
    const rows = Array.from({ length: FIT + 1 }, (_, i) => told(`you:both${i}`, words(i), i));
    try {
      const lines = await withCorrections(rows, () => ask(DAY_QUESTION));
      const size = (section: string) =>
        lines.filter((l) => l.section === section).reduce((n, l) => n + l.text.length, 0);
      const longest = (section: string) =>
        Math.max(0, ...lines.filter((l) => l.section === section).map((l) => l.text.length));
      const toldSize = size('told');
      const caresSize = size('cares');
      t.diagnostic(
        `told ${toldSize}, cares ${caresSize}, longest care ${longest('cares')}, caps ${CAP}, ${CARES_CAP}`
      );
      assert.ok(
        toldSize <= CAP && CAP - toldSize < LINE,
        `what they told Uuli takes ${toldSize} of ${CAP}`
      );
      assert.ok(caresSize > 0, 'cares pack beside a full budget of what they told Uuli');
      assert.ok(
        caresSize <= CARES_CAP && CARES_CAP - caresSize < longest('cares'),
        `what matters takes ${caresSize} of ${CARES_CAP}, lines up to ${longest('cares')}`
      );
    } finally {
      await mem.db.query('delete from cares');
    }
  });

  test('corrections nearest the question come first, then the newest, and the rest of beliefs keep their places', async () => {
    const question = 'what bread do I bake';
    pinned.set(question, axis(0));
    const rows = [
      told('you:none', 'I moved house in October', 1),
      told('you:far', 'I stopped running', 2, axis(5)),
      told('you:near', 'I bake rye, not sourdough', 300, axis(0))
    ];
    const mem = await memory();
    const held = Array.from({ length: 8 }, (_, i) => ({
      ...told(`uuli.topics:held${i}`, `Into thing ${i}`, 0, axis(0)),
      by: 'uuli.topics',
      status: 'heard' as const
    }));
    await seedBeliefs(held);
    try {
      const lines = await withCorrections(rows, () => ask(question));
      assert.deepEqual(
        lines.filter((l) => l.section === 'told').map((l) => l.cite),
        // The nearest first; the two equally far (one with no vector of its own), newest first.
        await Promise.all(['you:near', 'you:none', 'you:far'].map(citeFor))
      );
      // The user's own beliefs, now with vectors, take none of the eight places beliefs have.
      assert.equal(lines.filter((l) => l.section === 'believes').length, 8);

      // With no question, the newest come first.
      const r = await withCorrections(rows, async () =>
        recall(
          { purpose: 'mcp:who_am_i', budget: RECALL_BUDGET.mcp },
          { gate: await openGate('mcp:who_am_i'), now: NOW }
        )
      );
      assert.deepEqual(
        r.evidence.filter((e) => e.cite.startsWith('told:')).map((e) => e.cite),
        await Promise.all(['you:none', 'you:far', 'you:near'].map(citeFor))
      );
    } finally {
      await mem.db.query(`delete from claims`);
    }
  });

  test('the reveal and the Mirror send every one of 50 corrections, past the cap recall keeps', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => told(`you:all${i}`, words(i), i));
    await withCorrections(rows, async () => {
      const reveal = (await revealPrompt('')).split('\n');
      const mirror = (await mirrorPrompt()).request.prompt.text.split('\n');
      for (let i = 0; i < 50; i++) {
        assert.ok(reveal.includes(`- They told Uuli: ${words(i)}`), `reveal: ${i}`);
        assert.ok(mirror.includes(`- They told Uuli: ${words(i)}`), `Mirror: ${i}`);
      }
    });
  });

  /** A chat answer that rested on these beliefs, as a chat saves it. Returns the answer's id. */
  async function answerCiting(
    chat: string,
    cites: string[],
    text = 'An answer.',
    refs: string[] = []
  ): Promise<string> {
    const db = (await memory()).db;
    await db.query(`insert into chats (id, title) values ($1, 'A chat')`, [chat]);
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, cites, refs)
       values ($1, $2, 'uuli', $3, $4::jsonb, $5::jsonb)`,
      [`${chat}-answer`, chat, text, JSON.stringify(cites), JSON.stringify(refs)]
    );
    return `${chat}-answer`;
  }

  const DECK = { id: 'k:deck', title: 'Print the slide deck' };
  /** An answer that names one item. */
  const OWED = 'You still owe Marco the pricing slide.';

  test("That's wrong on an answer that cited one item offers to mark that item done, by id, and changes nothing", async () => {
    const db = (await memory()).db;
    const status = async (id: string) =>
      (await db.query<{ status: string }>(`select status from keepers where id = $1`, [id])).rows[0]
        ?.status;
    const done = await correctAnswer(
      await answerCiting('c3', [], OWED, [`item:${SLIDE.id}`]),
      'That is wrong, I sent it yesterday'
    );
    assert.deepEqual(done.offer, SLIDE);
    assert.equal(await status('k:slide'), 'open');
    // No word is read for a done: one cited item is offered whatever the words, and the press
    // decides. An answer that cited no item offers nothing, however plainly the words name one.
    const notDone = await correctAnswer(
      await answerCiting('c4', [], OWED, [`item:${SLIDE.id}`]),
      'The pricing slide is for Tuesday'
    );
    assert.deepEqual(notDone.offer, SLIDE);
    const named = await correctAnswer(
      await answerCiting('c4b', [], OWED),
      'The pricing slide is done'
    );
    assert.equal(named.offer, null);
    // Two items cited: Uuli cannot tell which, so it offers neither.
    const two = await correctAnswer(
      await answerCiting('c4c', [], OWED, [`item:${SLIDE.id}`, `item:${LOAVES.id}`]),
      'I sent it already'
    );
    assert.equal(two.offer, null);
  });

  test("That's wrong on an item the secret check holds offers Mark done untitled", async () => {
    const mem = await memory();
    const KEY = { id: 'k:key', title: 'Send Ray the wifi password: orchard42 tomorrow' };
    const answer = 'You still need to send Ray the wifi details.';
    await mem.db.query(`insert into keepers (id, kind, title, who) values ($1, 'ask', $2, 'Ray')`, [
      KEY.id,
      KEY.title
    ]);
    try {
      const held = await correctAnswer(
        await answerCiting('c6', [], answer, [`item:${KEY.id}`]),
        'I sent it already'
      );
      assert.deepEqual(held.offer, { id: KEY.id, title: null });
    } finally {
      await mem.db.query(`delete from keepers where id = $1`, [KEY.id]);
    }
  });
});

describe('what recall packs', () => {
  before(emptyMemory);

  // A stand-in for the embedding model: every text its own direction, so meaning finds nothing by
  // chance and the words in a question decide what memory comes back.
  const seen = new Map<string, number[]>();
  const fakeEmbedder = async (texts: string[]) =>
    texts.map((t) => {
      if (!seen.has(t)) {
        const i = seen.size;
        seen.set(
          t,
          Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0))
        );
      }
      return seen.get(t)!;
    });

  before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

  // Friday 20 November 2026, 3 pm, local time.
  const NOW = new Date(2026, 10, 20, 15, 0);
  const at = (hour: number) => new Date(2026, 10, 20, hour, 0).toISOString();
  const DAY_QUESTION = 'Tell me about my day and what is coming';
  const OTHER_QUESTION = 'what is coming up';
  const HEADLINE = 'A baker who designs brands by day.';
  // The headline is the reveal's read of the user, so it reaches the AI marked as Uuli's guess.
  const SAID_HEADLINE = `${HEADLINE} ${GUESS_MARK}`;

  const ask = async (question: string, budget: number) => {
    const r = await recall(
      { question, purpose: 'chat', budget },
      { gate: await openGate('chat'), now: NOW }
    );
    return r.evidence.map((e) => ({ ...e, section: sectionOf(e.cite) }));
  };
  type Line = Awaited<ReturnType<typeof ask>>[number];
  const textsIn = (lines: Line[], section: string) =>
    lines.filter((l) => l.section === section).map((l) => l.text);
  /** Each section once, in the order its first line was packed. */
  const order = (lines: Line[]) => [...new Set(lines.map((l) => l.section))];
  // The room lines take in the budget: a list item's fenced title counts too (`roomOf`).
  const size = (lines: Line[]) => lines.reduce((n, l) => n + roomOf(l), 0);

  before(async () => {
    const mem = await memory();
    await seedBeliefs([
      {
        id: 'you:market',
        statement: 'I sell bread at the Saturday market',
        about: [],
        kind: 'fact',
        confidence: 'high',
        status: 'confirmed',
        evidence: [],
        since: '2026-11-01T00:00:00.000Z',
        lastConfirmed: '2026-11-01T00:00:00.000Z',
        yourWords: 'I sell bread at the Saturday market',
        receipts: [],
        by: 'you'
      },
      {
        id: 'uuli.topics:levain',
        statement: 'Into levain',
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
        embedding: Array.from({ length: DIM }, (_, j) => (j === DIM - 1 ? 1 : 0))
      }
    ]);
    // The day: the second hour's line is long, the ones after it short.
    const moments = [
      { hour: 8, title: 'Sourdough timings' },
      { hour: 9, title: `Brand guidelines ${'and more '.repeat(30)}` },
      { hour: 10, title: 'Duolingo' },
      { hour: 11, title: 'Maps' }
    ];
    for (const m of moments)
      await mem.db.query(
        `insert into moments (id, at, source, app, kind, title, detail) values ($1, $2, 'browser', 'Safari', 'visit', $3, 'example.com')`,
        [`m:${m.hour}`, at(m.hour), m.title]
      );
    for (const [id, title] of [
      ['k:slide', 'Send the pricing slide'],
      ['k:loaves', 'Bring 30 loaves']
    ])
      await mem.db.query(
        `insert into keepers (id, kind, title, who) values ($1, 'ask', $2, 'Marco')`,
        [id, title]
      );
    // A weekly meeting three times, and a haircut once. Calendar items carry no series id.
    const upcoming = (id: string, title: string, day: number) => ({
      id,
      type: 'item' as const,
      kind: 'upcoming',
      label: title,
      text: `Coming up on 2026-11-${day}: "${title}" (meeting).`,
      at: new Date(Date.UTC(2026, 10, day, 9)).toISOString(),
      weight: 1
    });
    await mem.upsertNodes([
      upcoming('u:standup-30', 'Studio standup', 30),
      upcoming('u:standup-23', 'Studio standup', 23),
      upcoming('u:standup-25', 'Studio standup', 25),
      upcoming('u:haircut', 'Haircut', 24)
    ]);
    await mem.saveReveal('r1', 'run1', {
      headline: HEADLINE,
      observations: [],
      questions: [],
      withheld: [],
      createdAt: '2026-11-19T00:00:00.000Z'
    } as unknown as Reveal);
    // Its headline as the reveal builds it: a claim per sentence (the truth layer).
    const { formHeadline } = await import('../src/lib/server/truth/formed.ts');
    await formHeadline({ headline: HEADLINE }, new Date('2026-11-19T00:00:00.000Z'));
  });

  test('a question about the day sends the day first, in its own budget, then the list in its own and what the user told Uuli', async () => {
    const all = await ask(DAY_QUESTION, 1e9);
    assert.deepEqual(order(all).slice(0, 3), ['day', 'list', 'told'], order(all).join(', '));
    assert.equal(textsIn(all, 'day').length, 6, 'the heading, the whole day and four hours');
    // The day has a budget of its own: a small budget for the rest still carries it.
    const small = await ask(DAY_QUESTION, 500);
    assert.equal(textsIn(small, 'day').length, 6);
  });

  test('a question not about a day keeps the order: what is coming up (it asks what is coming), today (a chat always has it), the list (each in its own budget), what they told Uuli, beliefs, memory, the headline', async () => {
    const all = await ask(OTHER_QUESTION, 1e9);
    assert.deepEqual(
      order(all).filter((s) => s !== 'ranked'),
      ['ahead', 'day', 'list', 'told', 'believes', 'memory', 'reveal']
    );
    // One day ahead, with nothing coming in it, still has the list, in its own budget.
    const oneDay = await ask('what is coming up tomorrow', 1e9);
    assert.deepEqual(
      order(oneDay).filter((s) => s !== 'ranked'),
      ['ahead', 'day', 'list', 'told', 'believes', 'memory', 'reveal']
    );
  });

  test('a day cut for its budget stops at the first hour that does not fit, so it never has a hidden gap', async () => {
    // The day's budget is never more than twice the rest's: here the long hour does not fit.
    const day = textsIn(await ask(DAY_QUESTION, 1e9), 'day');
    const long = day.findIndex((t) => t.includes('Brand guidelines'));
    assert.ok(long > 0 && long < day.length - 1, 'a shorter hour follows the long one');
    const room = day.slice(0, long).reduce((n, t) => n + t.length, 0) + day.at(-1)!.length;
    const packed = await ask(DAY_QUESTION, Math.ceil(room / 2));
    assert.deepEqual(textsIn(packed, 'day'), day.slice(0, long));
  });

  test('a section stops at the first line that does not fit, so it never has a hidden gap', async () => {
    // Three items due on the days ahead, in time order: a short one, a long one, a short one.
    const mem = await memory();
    const items = [
      ['k:gap-1', 'Proof the rye', '2026-11-21'],
      ['k:gap-2', `Redo the menu boards ${'and more '.repeat(30)}`, '2026-11-22'],
      ['k:gap-3', 'Order flour', '2026-11-23']
    ] as const;
    for (const [id, title, day] of items)
      await mem.db.query(
        `insert into keepers (id, kind, title, who, due_day) values ($1, 'ask', $2, 'Marco', $3)`,
        [id, title, day]
      );
    try {
      const notDay = (ls: Line[]) => ls.filter((l) => l.section !== 'day');
      const all = notDay(await ask(DAY_QUESTION, 1e9));
      // List lines with their words inline, as the budget counts them.
      const listOf = (ls: Line[]) =>
        ls.filter((l) => l.section === 'list').map((l) => withTheirWords(l));
      const list = listOf(all);
      const long = list.findIndex((t) => t.includes('Redo the menu boards'));
      assert.ok(long > 0 && long < list.length - 1, list.join('\n'));
      // The list's room is twice the budget: room for the items before the long one, and for a
      // short item, but not the long one.
      const room = list.slice(0, long).reduce((n, t) => n + t.length, 0) + list.at(-1)!.length;
      const budget = Math.ceil(room / 2);
      const packed = notDay(await ask(DAY_QUESTION, budget));
      assert.deepEqual(listOf(packed), list.slice(0, long));
    } finally {
      await mem.db.query(`delete from keepers where id = any($1)`, [items.map((i) => i[0])]);
    }
  });

  test('the headline always reaches the AI, even when the rest fills the budget', async () => {
    for (const budget of [SAID_HEADLINE.length, 200, 600]) {
      // The day, the list and what they told Uuli have budgets of their own.
      const packed = (await ask(DAY_QUESTION, budget)).filter(
        (l) => l.section !== 'day' && l.section !== 'list' && l.section !== 'told'
      );
      assert.deepEqual(textsIn(packed, 'reveal'), [SAID_HEADLINE], `budget ${budget}`);
      assert.ok(size(packed) <= budget, `budget ${budget}`);
    }
  });

  test('with room for everything, every line reaches the AI, a repeated meeting once with all its dates', async () => {
    const all = await ask(OTHER_QUESTION, 1e9);
    const standups = all.filter((l) => l.text.startsWith('Studio standup:'));
    assert.deepEqual(
      standups.map((l) => l.text),
      [
        'Studio standup: Coming up on 2026-11-23: "Studio standup" (meeting). Also on 2026-11-25, 2026-11-30, the dates search found; there may be more.'
      ]
    );
    // A title seen once keeps its line as it is.
    assert.ok(all.some((l) => l.text === 'Haircut: Coming up on 2026-11-24: "Haircut" (meeting).'));
    // Two items under their place's heading.
    assert.equal(textsIn(all, 'list').length, 3);
    assert.deepEqual(textsIn(all, 'reveal'), [SAID_HEADLINE]);
  });

  test('with no headline, no room is set aside', async () => {
    const mem = await memory();
    // Forget hides a reveal older than it from recall.
    await mem.setSetting('forgotten-at', NOW.toISOString());
    const all = await ask(OTHER_QUESTION, 1e9);
    assert.equal(textsIn(all, 'reveal').length, 0);
    // A budget of exactly what is offered packs all of it.
    assert.deepEqual(await ask(OTHER_QUESTION, size(all)), all);
  });

  test('a ranked list names a repeated meeting once, with how many there are', async (t) => {
    const mem = await memory();
    const more = ['Book club', 'Pottery class', 'Sketch night'].map((title, i) => ({
      id: `u:more-${i}`,
      type: 'item' as const,
      kind: 'upcoming',
      label: title,
      text: `Coming up on 2026-11-${26 + i}: "${title}" (meeting).`,
      at: new Date(Date.UTC(2026, 10, 26 + i, 9)).toISOString(),
      weight: 1,
      // Ranked lists follow the kinds of the nearest hits by meaning, so these carry a vector.
      embedding: Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0))
    }));
    t.after(() => mem.db.query(`delete from nodes where id = any($1)`, [more.map((m) => m.id)]));
    await mem.upsertNodes(more);

    const ranked = (await ask(OTHER_QUESTION, 1e9))
      .map((l) => l.text)
      .filter((text) => text.startsWith('upcoming #'));
    // Soonest first: the standup's first date is the 23rd.
    assert.deepEqual(ranked, [
      'upcoming #1: Studio standup (1), 3 of them',
      'upcoming #2: Haircut (1)',
      'upcoming #3: Book club (1)',
      'upcoming #4: Pottery class (1)',
      'upcoming #5: Sketch night (1)'
    ]);
  });

  const recallAt = async (question: string, budget: number) =>
    recall({ question, purpose: 'chat', budget }, { gate: await openGate('chat'), now: NOW });

  test('a day cut is reported with the hours it left out', async () => {
    const all = await ask(DAY_QUESTION, 1e9);
    const day = textsIn(all, 'day');
    const long = day.findIndex((t) => t.includes('Brand guidelines'));
    const before = all.slice(
      0,
      all.findIndex((l) => l.text === day[long])
    );
    const reveal = size(all.filter((l) => l.section === 'reveal'));
    const r = await recallAt(DAY_QUESTION, size(before) + reveal + day.at(-1)!.length);
    assert.deepEqual(
      r.omitted.find((o) => o.section === 'day'),
      { section: 'day', why: 'cut', sent: long, of: day.length, hours: [9, 12] }
    );
  });

  test('a long line in a section of lines that stand alone is skipped, and a shorter one after it still packs', async (t) => {
    const mem = await memory();
    // A long note the question's words find, weighted to come before the meetings.
    await mem.upsertNodes([
      {
        id: 'n:plan',
        type: 'item' as const,
        kind: 'note',
        label: 'Bakery plan',
        text: `What is coming up for the bakery: ${'flour and rye, '.repeat(20)}`,
        weight: 100
      }
    ]);
    t.after(() => mem.db.query(`delete from nodes where id = 'n:plan'`));
    const all = await ask(OTHER_QUESTION, 1e9);
    const near = textsIn(all, 'memory');
    const long = near.findIndex((t, i) => near.slice(i + 1).some((u) => u.length < t.length));
    assert.ok(long >= 0, 'a shorter memory line follows a longer one');
    const short = near.slice(long + 1).find((u) => u.length < near[long].length)!;
    const before = all.slice(
      0,
      all.findIndex((l) => l.text === near[long])
    );
    const reveal = size(all.filter((l) => l.section === 'reveal'));
    // Coming up, the list and the day have budgets of their own.
    const main = before.filter(
      (l) =>
        l.section !== 'ahead' && l.section !== 'list' && l.section !== 'day' && l.section !== 'apps'
    );
    const r = await recallAt(OTHER_QUESTION, size(main) + reveal + short.length);
    const sent = r.evidence.map((e) => e.text);
    assert.ok(sent.includes(short), 'the shorter line after the long one packs');
    assert.ok(!sent.includes(near[long]));
    // The nearest memory is a sample, not a record: its cut is not named.
    assert.equal(
      r.omitted.find((o) => o.section === 'memory'),
      undefined
    );
  });

  test('with room for everything, nothing is reported as left out', async () => {
    assert.deepEqual((await recallAt(OTHER_QUESTION, 1e9)).omitted, []);
  });

  test('a ranked list cut by the budget sends its first lines and is not named as left out', async (t) => {
    const mem = await memory();
    const more = ['Book club', 'Pottery class', 'Sketch night'].map((title, i) => ({
      id: `u:cut-${i}`,
      type: 'item' as const,
      kind: 'upcoming',
      label: title,
      text: `Coming up on 2026-11-${26 + i}: "${title}" (meeting).`,
      at: new Date(Date.UTC(2026, 10, 26 + i, 9)).toISOString(),
      weight: 1,
      embedding: Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0))
    }));
    t.after(() => mem.db.query(`delete from nodes where id = any($1)`, [more.map((m) => m.id)]));
    await mem.upsertNodes(more);
    const all = await ask(OTHER_QUESTION, 1e9);
    const ranked = textsIn(all, 'ranked');
    assert.equal(ranked.length, 5);
    // Room for everything before the third ranked line, and the headline set aside: two are sent.
    const third = all.findIndex((l) => l.text === ranked[2]);
    const reveal = size(all.filter((l) => l.section === 'reveal'));
    // What is coming up, the list, the day and what they told Uuli have budgets of their own.
    const own = new Set(['ahead', 'list', 'told', 'day', 'apps']);
    const room = size(all.slice(0, third).filter((l) => !own.has(l.section)));
    const r = await recallAt(OTHER_QUESTION, room + reveal);
    assert.deepEqual(
      r.evidence.filter((e) => e.text.startsWith('upcoming #')).map((e) => e.text),
      ranked.slice(0, 2)
    );
    assert.equal(
      r.omitted.find((o) => o.section === 'ranked'),
      undefined
    );
  });

  // Packing on a busy day, moved here from the app time chat rows: what matters to them stops at
  // its share, an app question keeps its numbers ahead of the day, and a day question keeps its
  // day. They run last, on a memory cleared of the rows above, on Tuesday 24 November 2026, 3 pm.
  const TUESDAY = new Date(2026, 10, 24, 15, 0, 0, 0);
  const on = (m: number, d: number, h: number, min = 0) => new Date(2026, m, d, h, min);
  const freeze = () => mock.timers.enable({ apis: ['Date'], now: TUESDAY.getTime() });
  type Turn = { role: 'you' | 'uuli'; text: string };
  const you = (text: string): Turn => ({ role: 'you', text });
  const uuli = (text: string): Turn => ({ role: 'uuli', text });

  describe('a busy day', () => {
    before(async () => {
      const db = (await memory()).db;
      for (const table of ['claims', 'renderings', 'keepers', 'nodes', 'reveals', 'moments'])
        await db.query(`delete from ${table}`);
    });
    afterEach(() => mock.timers.reset());

    // A busy day: today's window titles fill the day block to an exact size, while app time stays
    // the same few hundred characters.
    const DAY_APPS = ['Warp', 'Slack', 'Arc', 'Cursor', 'Figma'];
    const FILLER = 'notes for the spring tram timetable draft, ';
    const titled = (n: number) => FILLER.repeat(Math.ceil(n / FILLER.length)).slice(0, n);
    const SLACK_TODAY = 'how long was I in Slack today?';
    const TODAY_CHAT = 'day:2026-11-24';

    /** Today's moments: one focus stretch of 10 minutes per title length, five an hour from 8 am. */
    async function noteToday(lengths: number[]): Promise<void> {
      const db = (await memory()).db;
      await db.query('delete from moments');
      await db.query('delete from app_history');
      for (const [i, n] of lengths.entries())
        await db.query(
          `insert into moments (id, at, source, app, kind, title, minutes, detail)
           values ($1, $2, 'apps', $3, 'focus', $3, 10, $4)`,
          [
            `busy${i}`,
            on(10, 24, 8 + Math.floor(i / 5), (i % 5) * 10).toISOString(),
            DAY_APPS[i % 5],
            titled(n)
          ]
        );
    }

    const dayText = async () =>
      textOf(await dayContext(await openGate('chat'), { day: dayOf(TUESDAY) }, true, TUESDAY));

    /** Notes a day whose block for "today" is exactly `size` characters. */
    async function busyDay(size: number): Promise<void> {
      for (let n = 1; n <= 35; n++) {
        await noteToday(new Array<number>(n).fill(1));
        const extra = size - (await dayText()).length;
        if (extra < 0) break;
        if (extra > n * 399) continue;
        await noteToday(
          Array.from({ length: n }, (_, i) => 1 + Math.min(399, Math.max(0, extra - i * 399)))
        );
        assert.equal((await dayText()).length, size, 'the day block is the size asked for');
        return;
      }
      assert.fail(`no day of ${size} characters`);
    }

    /** What recall packs for a chat, as `gather` asks it. */
    const packed = async (question: string, opts: { context?: string; earlier?: string[] } = {}) =>
      (
        await recall(
          { question, purpose: 'chat', budget: RECALL_BUDGET.chat },
          {
            gate: await openGate('chat'),
            now: TUESDAY,
            context: opts.context ?? null,
            earlier: opts.earlier ?? []
          }
        )
      ).evidence;

    type Packed = Awaited<ReturnType<typeof packed>>;
    const appLines = (e: Packed) => e.filter((x) => x.cite === cite('apps')).map((x) => x.text);
    const leftover = (e: Packed) => RECALL_BUDGET.chat - e.reduce((n, x) => n + x.text.length, 0);

    /** The heading, the coverage, the totals, then the limits line and By app reached the AI. */
    function keepsTheNumbers(e: Packed, heading: RegExp, what: string): void {
      const lines = appLines(e);
      assert.match(lines[0] ?? '', heading, what);
      assert.match(lines[1] ?? '', /^Uuli has app time from 24 Nov/, what);
      const totals = lines.findIndex((l) => l.startsWith('In front '));
      assert.ok(totals > 0, `${what}: no "In front" in ${JSON.stringify(lines)}`);
      assert.equal(lines[totals + 1], APP_TIME_LIMITS, `${what}: the limits line after the totals`);
      assert.match(lines[totals + 2] ?? '', /^By app: /, `${what}: By app after the limits line`);
    }

    /** A care of exactly `n` characters (at most 280, the most a care keeps), each one different. */
    const careOf = (i: number, n = 280) =>
      `Care ${i}: ${'evenings stay quiet for reading and a slow dinner with the family, '.repeat(5)}`
        .slice(0, n - 1)
        .trimEnd()
        .padEnd(n - 1, 'x') + '.';

    /** Adds these cares, each the user's own, kept in the order given. */
    async function addCares(texts: string[]): Promise<void> {
      const { addCare } = await import('../src/lib/server/cares/store.ts');
      const db = (await memory()).db;
      for (const [i, text] of texts.entries()) {
        const added = await addCare(text, TUESDAY);
        assert.ok(added.ok && added.care, `care ${i} is kept`);
        // Recall reads the user's cares by area, then score: one area and a falling score keep the
        // order given.
        await db.query(`update cares set area = 'family', score = $2 where id = $1`, [
          added.care.id,
          100 - i
        ]);
      }
    }

    const caresOf = (e: Packed) =>
      e.filter((x) => x.cite.startsWith(cite('cares'))).map((x) => x.text);
    /** A chat's care lines without the id each opens with, for change_item. */
    const careWords = (e: Packed) => caresOf(e).map((t) => t.replace(/^\(id care:[^)]+\) /, ''));
    const sizeOf = (lines: string[]) => lines.reduce((n, l) => n + l.length, 0);
    const dayLines = (e: Packed) => e.filter((x) => x.cite === cite('day')).map((x) => x.text);

    test('on a busy day fourteen long cares stop at their share, and an app question keeps every app line', async (t: TestContext) => {
      freeze();
      try {
        await busyDay(3_571);
        const alone = appLines(await packed(SLACK_TODAY));
        assert.ok(alone.length > 1, `the app block packs without cares: ${alone.length} lines`);
        await addCares(Array.from({ length: 14 }, (_, i) => careOf(i)));
        const e = await packed(SLACK_TODAY);
        const cares = caresOf(e);
        t.diagnostic(
          `cares ${cares.length} (${sizeOf(cares)} chars); app lines ${appLines(e).length} of ${alone.length}`
        );
        assert.ok(cares.length > 0, 'some cares pack');
        assert.ok(
          sizeOf(cares) <= RECALL_BUDGET.chat * CARES_SHARE,
          `cares take ${sizeOf(cares)} characters`
        );
        assert.deepEqual(appLines(e), alone, 'every app line packed without cares still packs');
      } finally {
        await (await memory()).db.query('delete from cares');
        await noteToday([]);
      }
    });

    test('a day question keeps every day line beside fourteen long cares', async (t: TestContext) => {
      freeze();
      try {
        await busyDay(2_500);
        const question = 'what did I do today?';
        const alone = dayLines(await packed(question));
        const block = textOf(
          await dayContext(await openGate('chat'), { day: dayOf(TUESDAY) }, true, TUESDAY)
        );
        // The heading, the whole day in one line, then each hour.
        assert.equal(
          alone.length,
          block.split('\n').filter((l) => l.trim()).length + 1,
          'the day fits'
        );
        await addCares(Array.from({ length: 14 }, (_, i) => careOf(i)));
        const e = await packed(question);
        t.diagnostic(
          `cares ${caresOf(e).length} (${sizeOf(caresOf(e))} chars); day lines ${dayLines(e).length} of ${alone.length}`
        );
        assert.ok(sizeOf(caresOf(e)) <= 1_000, `cares take ${sizeOf(caresOf(e))} characters`);
        assert.deepEqual(dayLines(e), alone, 'every day line still packs');
      } finally {
        await (await memory()).db.query('delete from cares');
        await noteToday([]);
      }
    });

    test('short cares all pack; a care past what is left of their share stops them, and later sections still pack', async () => {
      freeze();
      const db = (await memory()).db;
      try {
        await busyDay(800);
        const question = 'what did I do today?';
        const alone = await packed(question);
        const short = [
          'Weekends are for family.',
          'Mornings are for deep work.',
          'Call Mum on Sundays.'
        ];
        await addCares(short);
        const withShort = await packed(question);
        assert.deepEqual(careWords(withShort), short, 'three short cares all pack, in order');
        assert.ok(
          caresOf(withShort).every((t) => t.startsWith('(id care:')),
          'in a chat each care carries its id'
        );
        // Each line's number counts the cares before it, so only the lines themselves are compared.
        const lines = (e: { text: string; cite: string }[]) =>
          e.map(({ text, cite }) => ({ text, cite }));
        assert.deepEqual(
          lines(withShort.filter((x) => !x.cite.startsWith(cite('cares')))),
          lines(alone),
          'nothing else changes'
        );
        await db.query('delete from cares');

        // Three of 280, each with its id, nearly fill the chat's 1,000: a care of 200 does not fit,
        // so it and the short one after it are left out.
        const long = [careOf(1), careOf(2), careOf(3)];
        await addCares([...long, careOf(4, 200), 'Call Mum on Sundays.']);
        const e = await packed(question);
        assert.deepEqual(careWords(e), long);
        assert.deepEqual(dayLines(e), dayLines(alone), 'the day still packs whole');
      } finally {
        await db.query('delete from cares');
        await noteToday([]);
      }
    });

    test('a busy day with no app question packs every hour in the day budget', async () => {
      freeze();
      try {
        await busyDay(6_000);
        const e = await packed('what did I do today?');
        const hours = (
          await dayContext(await openGate('chat'), { day: dayOf(TUESDAY) }, true, TUESDAY)
        ).hours.map((h) => h.text);
        assert.ok(hours.length > 1);
        assert.deepEqual(
          dayLines(e).filter((t) => hours.includes(t)),
          hours,
          'every hour, in order'
        );
      } finally {
        await noteToday([]);
      }
    });

    /**
     * A busy day of `d` November: from 8 am to 7 pm, eight apps in turn every five minutes, and three
     * focus moments an hour, each with a window title of ordinary length.
     */
    async function busyHours(d: number): Promise<void> {
      const db = (await memory()).db;
      await db.query('delete from moments');
      await db.query('delete from app_history');
      const apps = ['Warp', 'Slack', 'Cursor', 'Figma', 'Notion', 'Arc', 'Zoom', 'Xcode'];
      for (let h = 8; h < 19; h++) {
        for (let k = 0; k < 12; k++)
          await db.query(
            `insert into app_history (id, start_at, end_at, bundle, app) values ($1, $2, $3, $4, $5)`,
            [
              `h${d}-${h}-${k}`,
              on(10, d, h, k * 5).toISOString(),
              on(10, d, h, k * 5 + 4).toISOString(),
              `test.${apps[(k + h) % 8]}`,
              apps[(k + h) % 8]
            ]
          );
        for (const [k, app] of apps.slice(0, 3).entries())
          await db.query(
            `insert into moments (id, at, source, app, kind, title, detail, minutes)
             values ($1, $2, 'watch', $3, 'focus', $3, $4, 11)`,
            [
              `m${d}-${h}-${k}`,
              on(10, d, h, k * 12).toISOString(),
              app,
              `Writing the dates reader for hour ${h}, window ${k} with a title of ordinary length`
            ]
          );
      }
    }

    /** The hours of the day block a chat prompt packed, as "HH:00". */
    /** A chat's line without the number a chat gives it (`[3] `), or a bullet where one is left. */
    const bare = (l: string) => l.replace(/^(?:- )?(?:\[\d+\] )?/, '');

    const dayHours = (prompt: string) =>
      prompt
        .split('\n')
        .filter((l) => l.includes('Writing the dates reader'))
        .map(bare)
        .filter((l) => /^\d\d:00 /.test(l))
        .map((l) => l.slice(0, 5));

    /** The app time section of a chat prompt, one line each, without bullets or numbers. */
    const appSection = (prompt: string) =>
      (prompt.split('Their app time:')[1] ?? '')
        .split('\n\n')[0]
        .split('\n')
        .filter((l) => l.trim())
        .map(bare);

    test('"are you sure about those numbers?" after a Slack question keeps each app\'s time', async (t: TestContext) => {
      // Tuesday 24 November 2026, 8 pm, in a chat about today: the day packs first and fills the
      // budget down to the room kept for app time's core.
      mock.timers.enable({ apis: ['Date'], now: on(10, 24, 20).getTime() });
      try {
        await busyHours(24);
        const prompt = await chatPrompt({
          question: 'are you sure about those numbers?',
          context: TODAY_CHAT,
          history: [you(SLACK_TODAY), uuli('About 2 hours.')]
        });
        const apps = appSection(prompt.text);
        t.diagnostic(
          `day hours ${dayHours(prompt.text).length} of 11; app lines ${apps.length}, core ${apps.slice(0, 5).reduce((n, l) => n + l.length, 0)} chars`
        );
        assert.ok(prompt.text.indexOf('Their day') < prompt.text.indexOf('Their app time'));
        assert.equal(apps[3], APP_TIME_LIMITS);
        // Slack's own time, so the answer can check the number the user asked about.
        assert.match(apps[4] ?? '', /^By app: .*\bSlack \(chat\) \d+h \d\dm\b/);
      } finally {
        await noteToday([]);
      }
    });
  });
});
