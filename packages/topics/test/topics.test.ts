// findTopics with hand-made vectors, so no model is loaded. Each made-up
// theme gets its own direction; members sit near it with a little seeded noise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTopics, seeded, shorten, tokenize, type TopicInput } from '../src/index.ts';

const D = 16;

/** A fake embedder: the vector for a body is its theme's axis plus noise. */
function fakeEmbed(themeOf: (body: string) => number, noise = 0.15) {
  const calls: string[][] = [];
  const fn = async (texts: string[]) => {
    calls.push(texts);
    return texts.map((t) => {
      let h = 0;
      for (const c of t) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      const rand = seeded(h);
      const v = Array.from({ length: D }, () => (rand() - 0.5) * noise);
      v[themeOf(t)] += 1;
      return v;
    });
  };
  return { fn, calls };
}

const THEMES = [
  ['sourdough', 'starter', 'loaf', 'crumb', 'flour'],
  ['marathon', 'tempo', 'pace', 'mileage', 'shoes'],
  ['kyoto', 'temple', 'ryokan', 'train', 'itinerary']
];

function inputs(): TopicInput[] {
  const out: TopicInput[] = [];
  THEMES.forEach((words, t) => {
    for (let i = 0; i < 8; i++) {
      const w = [words[i % 5], words[(i + 2) % 5], words[(i + 3) % 5]];
      out.push({
        id: `${t}-${i}`,
        source: 'browser',
        kind: i % 3 === 0 ? 'search' : 'page',
        label: `${w.join(' ')} guide ${i}`,
        body: `${w.join(' ')} guide ${i} (site${t})`,
        at: new Date(Date.UTC(2026, 5 + (i % 3), 10, 9 + t)).toISOString(),
        weight: 2
      });
    }
  });
  // Two lonely items that fit nothing: a topic of one or two is dropped.
  out.push({ id: 'odd-1', source: 'browser', kind: 'page', label: 'odd', body: 'odd one (x)' });
  out.push({ id: 'odd-2', source: 'browser', kind: 'page', label: 'odd', body: 'odd two (x)' });
  return out;
}

const themeOf = (body: string) => {
  for (let t = 0; t < THEMES.length; t++) if (THEMES[t].some((w) => body.includes(w))) return t;
  return 10 + (body.length % 5);
};

test('three made-up themes become three topics with their own keywords', async () => {
  const { fn } = fakeEmbed(themeOf);
  const topics = await findTopics(inputs(), { embed: fn });
  assert.equal(topics.length, 3);
  for (const topic of topics) {
    assert.equal(topic.size, 8);
    assert.equal(topic.weight, 16);
    const word = topic.keywords.find((k) => !k.startsWith('site'));
    const theme = THEMES.find((words) => word && words.includes(word));
    assert.ok(theme, `keywords ${topic.keywords.join(' ')} come from one theme`);
    for (const k of topic.keywords) {
      assert.ok(theme.includes(k) || k.startsWith('site'), `"${k}" belongs to the theme`);
    }
    assert.ok(!topic.keywords.includes('guide'), 'a word in every body is not distinctive');
    assert.equal(topic.examples.length, 5);
    assert.deepEqual(topic.sources, ['browser']);
    assert.deepEqual(topic.kinds, ['page', 'search']);
    assert.equal(
      Object.values(topic.months).reduce((s, c) => s + c, 0),
      8
    );
    assert.deepEqual(Object.keys(topic.months), ['2026-06', '2026-07', '2026-08']);
    assert.equal(Object.keys(topic.hours).length, 1);
    assert.match(Object.keys(topic.hours)[0], /^h\d\d$/);
    assert.ok(topic.first && topic.last && topic.first < topic.last);
    assert.match(topic.id, /^topic-[0-9a-f]{12}$/);
  }
  assert.equal(new Set(topics.map((t) => t.id)).size, 3);
});

test('the same inputs in any order give the same topics', async () => {
  const a = await findTopics(inputs(), { embed: fakeEmbed(themeOf).fn });
  const b = await findTopics(inputs().reverse(), { embed: fakeEmbed(themeOf).fn });
  assert.deepEqual(a, b);
});

test('a topic lists the id of every item clustered into it, identical bodies each once', async () => {
  const twin: TopicInput = {
    id: '0-twin',
    source: 'browser',
    kind: 'page',
    label: 'twin',
    body: inputs()[0].body
  };
  const topics = await findTopics([twin, ...inputs()], { embed: fakeEmbed(themeOf).fn });
  const members = topics.map((t) => t.members).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const theme = (t: number) => Array.from({ length: 8 }, (_, i) => `${t}-${i}`);
  assert.deepEqual(members, [[...theme(0), '0-twin'].sort(), theme(1), theme(2)]);
});

test('identical bodies are embedded once and counted every time', async () => {
  const { fn, calls } = fakeEmbed(themeOf);
  const many: TopicInput[] = Array.from({ length: 6 }, (_, i) => ({
    id: `s${i}`,
    source: 'browser',
    kind: 'search',
    label: 'sourdough starter',
    body: '  sourdough   starter ',
    weight: 3
  }));
  const topics = await findTopics(many, { embed: fn });
  assert.deepEqual(calls, [['sourdough starter']]);
  assert.equal(topics.length, 1);
  assert.equal(topics[0].size, 6);
  assert.equal(topics[0].weight, 18);
  assert.deepEqual(topics[0].examples, ['sourdough starter']);
});

test('minSize and maxTopics trim the list, largest first', async () => {
  const embed = fakeEmbed(themeOf).fn;
  const small = inputs().filter((i) => !i.id.startsWith('2-') || Number(i.id.slice(2)) < 3);
  const all = await findTopics(small, { embed });
  assert.deepEqual(
    all.map((t) => t.size),
    [8, 8]
  );
  const relaxed = await findTopics(small, { embed, minSize: 3 });
  assert.deepEqual(
    relaxed.map((t) => t.size),
    [8, 8, 3]
  );
  const one = await findTopics(small, { embed, maxTopics: 1 });
  assert.equal(one.length, 1);
  assert.equal(await findTopics([], { embed }).then((t) => t.length), 0);
});

test('keywords skip stop words, numbers, URL pieces, file extensions and hashes', () => {
  assert.deepEqual(
    tokenize(
      'The 2026 Best www.example.com/index.html Guide to PDF Sourdough v2 3f9a2c1d4e5b loaves'
    ),
    ['example', 'sourdough', 'loaves']
  );
});

test('examples are shortened on a word boundary', () => {
  const long = 'word '.repeat(30).trim();
  const s = shorten(long);
  assert.ok(s.length <= 80);
  assert.ok(s.endsWith('…'));
  assert.equal(shorten('short'), 'short');
});

test('everyday titles (posts, videos, products) group as well as technical ones', async () => {
  const everyday: Record<string, string[]> = {
    recipes: [
      'Easy chicken tikka masala',
      'Banana bread recipe',
      'One-pan lemon chicken',
      'Beef stew recipe',
      'Chicken noodle soup'
    ],
    sneakers: [
      'Nike Pegasus review',
      'Adidas Samba restock',
      'New Balance 990 sizing',
      'Sneaker release calendar',
      'Hoka Clifton sale'
    ],
    show: [
      'The Lighthouse Keepers recap',
      'Lighthouse Keepers finale theory',
      'Who betrayed Elsie',
      'Lighthouse Keepers season two',
      'Captain Morrow explained'
    ],
    team: [
      'Maple Hawks win in overtime',
      'Hawks trade rumors',
      'Maple Hawks highlights',
      'Hawks playoff odds',
      'Maple Hawks new goalie'
    ],
    parenting: [
      'Toddler sleep regression',
      'Best car seat for toddlers',
      'Potty training tips',
      'Picky eater ideas',
      'Daycare drop-off tears'
    ],
    travel: [
      'Lisbon itinerary 5 days',
      'Cheap flights to Kyoto',
      'Best hotels in Lisbon',
      'Kyoto with kids',
      'Iceland ring road trip'
    ]
  };
  const names = Object.keys(everyday);
  const axis = new Map<string, number>();
  const list: TopicInput[] = names.flatMap((name, t) =>
    everyday[name].map((label, i) => {
      axis.set(`${label} (YouTube)`, t);
      return {
        id: `${name}${i}`,
        source: 'browser' as const,
        kind: 'page',
        label,
        body: `${label} (YouTube)`
      };
    })
  );
  const topics = await findTopics(list, { embed: fakeEmbed((b) => axis.get(b) ?? 15).fn });
  assert.equal(topics.length, names.length);
  for (const topic of topics) {
    const theme = names.find((n) => everyday[n].includes(topic.examples[0]));
    assert.ok(theme);
    assert.deepEqual([...topic.examples].sort(), [...everyday[theme].sort()]);
    assert.ok(!topic.keywords.includes('youtube'), 'a site on every title is not a keyword');
  }
});

test('two halves of one interest merge when they share words, not when they do not', async () => {
  // Two directions 0.6 apart: below the meaning-only merge, above the gentler one.
  const a = (i: number) => `best hotels in lisbon ${'abcdefgh'[i]}`;
  const b = (i: number) => `cheap flights to lisbon ${'abcdefgh'[i]}`;
  const c = (i: number) => `vintage synth repair ${'abcdefgh'[i]}`;
  const vec = (body: string) => {
    const v = new Array(D).fill(0);
    if (body.startsWith('best')) v[0] = 1;
    else if (body.startsWith('cheap')) [v[0], v[1]] = [0.6, 0.8];
    else [v[0], v[2]] = [0.6, 0.8];
    return v;
  };
  const embed = async (texts: string[]) => texts.map(vec);
  const make = (f: (i: number) => string, tag: string) =>
    Array.from({ length: 6 }, (_, i) => ({
      id: `${tag}${i}`,
      source: 'browser' as const,
      kind: 'search',
      label: f(i),
      body: f(i)
    }));
  // The synth topic is there so "lisbon" is rare across the whole set, as a real word would be.
  const shared = await findTopics([...make(a, 'a'), ...make(b, 'b'), ...make(c, 'c')], { embed });
  assert.deepEqual(
    shared.map((t) => t.size),
    [12, 6],
    'lisbon hotels and lisbon flights are one topic'
  );
  const apart = await findTopics([...make(a, 'a'), ...make(c, 'c')], { embed });
  assert.equal(apart.length, 2, 'no shared words, no merge');
});

test('keyword-free groups only merge when zero overlap is allowed', async () => {
  // Two single searches are close enough for the keyword pass. Neither has a repeated word.
  const searches = ['harbor', 'marina'].map((body) => ({
    id: body,
    source: 'browser' as const,
    kind: 'search',
    label: body,
    body
  }));
  const opts = {
    minSize: 1,
    embed: async (texts: string[]) => texts.map((t) => axisPlus(t === 'harbor' ? {} : { 1: 4 / 3 }))
  };
  assert.equal((await findTopics(searches, opts)).length, 2);
  assert.equal((await findTopics(searches, { ...opts, overlap: 0 })).length, 1);
});

// Three messages share the label "Messages message" and sit right on the topic's centre; two
// pages with their own titles sit a little further out. The examples must say what the topic is
// about, so the page titles come first.
const exampleVectors: Record<string, number[]> = {};
function axisPlus(extra: Record<number, number>): number[] {
  const v = new Array(D).fill(0);
  v[0] = 1;
  for (const [j, x] of Object.entries(extra)) v[Number(j)] += x;
  return v;
}

const EXAMPLE_INPUTS: TopicInput[] = [
  ['msg-1', 'is the starter bubbly yet', { 1: 0.02 }],
  ['msg-2', 'starter doubled overnight', { 2: 0.02 }],
  ['msg-3', 'bring the starter on sunday', { 3: 0.02 }]
].map(([id, body, extra]) => {
  exampleVectors[body as string] = axisPlus(extra as Record<number, number>);
  return {
    id: id as string,
    source: 'messages',
    kind: 'message',
    label: 'Messages message',
    body: body as string
  };
});
for (const [id, title, axis] of [
  ['page-1', 'Sourdough hydration calculator', 5],
  ['page-2', 'High hydration sourdough loaf', 6]
] as const) {
  exampleVectors[title] = axisPlus({ [axis]: 0.5 });
  EXAMPLE_INPUTS.push({ id, source: 'browser', kind: 'page', label: title, body: title });
}

test('a message never gives a topic an example, since its label only names its app', async () => {
  const topics = await findTopics(EXAMPLE_INPUTS, {
    embed: async (texts) => texts.map((t) => exampleVectors[t])
  });
  assert.equal(topics.length, 1, 'the five bodies are one topic');
  const { examples } = topics[0];
  assert.deepEqual(
    [...examples.slice(0, 2)].sort(),
    ['High hydration sourdough loaf', 'Sourdough hydration calculator'],
    `examples were ${JSON.stringify(examples)}`
  );
  assert.ok(!examples.includes('Messages message'), `examples were ${JSON.stringify(examples)}`);
  assert.equal(examples.length, 2);
});

test("a topic's last is never after now, though a later input still counts toward it", async () => {
  const embed = async (texts: string[]) =>
    texts.map(() => Array.from({ length: D }, (_, d) => (d === 0 ? 1 : 0)));
  const now = new Date('2026-11-29T12:00:00.000Z');
  const dated = (id: string, label: string, at: string): TopicInput => ({
    id,
    source: 'calendar',
    kind: 'event',
    label,
    body: `angling club ${id}`,
    at
  });
  const [topic] = await findTopics(
    [
      dated('a', 'Angling club meeting', '2026-11-20T18:00:00.000Z'),
      dated('b', 'Angling club meeting', '2026-11-29T12:00:00.000Z'),
      dated('c', 'Angling club match', '2026-12-05T08:00:00.000Z')
    ],
    { embed, minSize: 2, now }
  );
  assert.ok(topic, 'the three inputs make one topic');
  assert.equal(topic.size, 3, 'the input ahead still counts');
  assert.equal(topic.last, '2026-11-29T12:00:00.000Z', 'an input exactly now counts as last');
  assert.deepEqual(topic.exampleLast, { 'Angling club meeting': '2026-11-29T12:00:00.000Z' });

  const [ahead] = await findTopics(
    [
      dated('d', 'Match', '2026-12-05T08:00:00.000Z'),
      dated('e', 'Match', '2026-12-06T08:00:00.000Z')
    ],
    {
      embed,
      minSize: 2,
      now
    }
  );
  assert.equal(ahead.last, undefined, 'a topic of coming events has no last');
  assert.equal(ahead.exampleLast, undefined, 'and its example no date');
});

test('an example several inputs share is dated by the newest of them, in any order', async () => {
  const at = ['2026-06-01T09:00:00.000Z', '2026-06-20T09:00:00.000Z'];
  const embed = async (texts: string[]) =>
    texts.map(() => Array.from({ length: D }, (_, d) => (d === 0 ? 1 : 0)));
  for (const order of [at, [...at].reverse()]) {
    const shared: TopicInput[] = order.map((when, i) => ({
      id: `starter-${i}`,
      source: 'browser',
      kind: 'search',
      label: 'sourdough starter',
      body: `sourdough starter ${when}`,
      at: when
    }));
    const [topic] = await findTopics(shared, { embed, minSize: 2 });
    assert.ok(topic, 'the two searches make one topic');
    assert.equal(topic.exampleLast?.['sourdough starter'], at[1], `inputs in order ${order}`);
  }
});

test("a topic's months and hours count every visit a page carries, not only its last", async () => {
  const embed = async (texts: string[]) =>
    texts.map(() => Array.from({ length: D }, (_, d) => (d === 0 ? 1 : 0)));
  // Each page was visited three times one March morning and once on a November night, its last.
  const last = new Date(2026, 10, 20, 22, 15).toISOString();
  const pages: TopicInput[] = Array.from({ length: 4 }, (_, i) => ({
    id: `page-${i}`,
    source: 'browser',
    kind: 'page',
    label: `sourdough starter feeding ${i}`,
    body: `sourdough starter feeding ${i}`,
    at: last,
    weight: 4,
    visits: { 'm2026-03': 3, 'm2026-11': 1, h09: 3, h22: 1 }
  }));
  // A search has no visit times: it counts once, at its own time.
  const search: TopicInput = {
    id: 'search-0',
    source: 'browser',
    kind: 'search',
    label: 'sourdough starter',
    body: 'sourdough starter',
    at: new Date(2026, 6, 4, 13, 5).toISOString()
  };
  const [topic] = await findTopics([...pages, search], { embed });
  assert.ok(topic, 'the pages and the search make one topic');
  assert.deepEqual(topic.months, { '2026-03': 12, '2026-07': 1, '2026-11': 4 });
  assert.deepEqual(topic.hours, { h09: 12, h13: 1, h22: 4 });
});
