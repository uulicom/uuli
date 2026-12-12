// Topics stay as they were when unrelated bodies change. Hand-made
// vectors, no model: each made-up interest has its own direction, its members sit near it, and
// lone bodies (one-off messages, odd pages) each point their own way. Every vector is seeded by
// its body, so a body always gets the same vector whatever else is in the set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTopics, seeded, type TopicInput } from '../src/index.ts';

const D = 64;
// Members of one interest sit about 0.72 apart, as titles of one interest do with bge-small.
const NOISE = 0.3;
const COMMON = 0.5;

function hash(s: string): number {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

/** An interest's member: its axis, a share every body has, and a little noise. A lone body: noise only. */
function vectorFor(body: string): number[] {
  const rand = seeded(hash(body));
  const lone = body.startsWith('lone');
  const v = Array.from({ length: D }, () => (rand() - 0.5) * (lone ? 2 : NOISE));
  if (!lone) v[Number(body.split(' ')[1])] += 1;
  v[D - 1] += COMMON;
  return v;
}
const embed = async (texts: string[]) => texts.map(vectorFor);

/** Bodies "<name> <axis> <i>" for each interest, then lone bodies "lone <tag> <i>". */
function inputsFor(interests: [string, number, number][], lone: string[]): TopicInput[] {
  const bodies = [
    ...interests.flatMap(([name, axis, size]) =>
      Array.from({ length: size }, (_, i) => `${name} ${axis} ${i}`)
    ),
    ...lone
  ];
  return bodies.map((body) => ({ id: body, source: 'browser', kind: 'page', label: body, body }));
}
const lone = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `lone ${tag} ${i}`);
const memberSets = (topics: { members: string[] }[]) =>
  topics.map((t) => t.members.join('|')).sort();

const INTERESTS: [string, number, number][] = [
  ['bread', 0, 4],
  ['clay', 1, 9],
  ['portuguese', 2, 7],
  ['futsal', 3, 6],
  ['halden', 4, 8],
  ['letterpress', 5, 6],
  ['safari', 6, 5]
];

test('changing unrelated bodies leaves every topic as it was', async () => {
  const a = await findTopics(inputsFor(INTERESTS, [...lone('a', 25), ...lone('b', 5)]), { embed });
  const b = await findTopics(inputsFor(INTERESTS, [...lone('a', 25), ...lone('c', 5)]), { embed });
  assert.deepEqual(memberSets(b), memberSets(a));
});

test('a thin interest of exactly minSize is kept whatever unrelated bodies come with it', async () => {
  for (const tag of ['b', 'c', 'd', 'e']) {
    const topics = await findTopics(inputsFor(INTERESTS, [...lone('a', 25), ...lone(tag, 8)]), {
      embed
    });
    const bread = topics.find((t) => t.members.some((m) => m.startsWith('bread')));
    assert.deepEqual(
      bread?.members,
      ['bread 0 0', 'bread 0 1', 'bread 0 2', 'bread 0 3'],
      `with lone bodies ${tag}`
    );
  }
});

test('in a set larger than 4,096 bodies a thin interest is still found and kept whole', async () => {
  // The old method trained on a 4,096 sample; this set is past it.
  const big: [string, number, number][] = INTERESTS.map(([name, axis, size]) => [
    name,
    axis,
    name === 'bread' ? 4 : size * 60
  ]);
  for (const tag of ['b', 'c']) {
    const inputs = inputsFor(big, [...lone('a', 2000), ...lone(tag, 40)]);
    assert.ok(inputs.length > 4096);
    const topics = await findTopics(inputs, { embed });
    const bread = topics.find((t) => t.members.some((m) => m.startsWith('bread')));
    assert.deepEqual(
      bread?.members,
      ['bread 0 0', 'bread 0 1', 'bread 0 2', 'bread 0 3'],
      `with lone bodies ${tag}`
    );
  }
});
