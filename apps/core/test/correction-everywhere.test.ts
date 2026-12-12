// A correction replaces the wrong claim everywhere: the same claim kept by the reveal and the
// Mirror, Uuli's other claims on the same subject, the topic the user gave up, and a Mirror
// insight a change of plan settles. Undo puts them all back. The fact shows in plain words,
// marked as told, never under What Uuli worked out. A throwaway memory; every person is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { ClaimId, MemoryNode, Reveal } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import type { Care } from '../src/lib/server/cares/store.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('correction-everywhere');

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { keepNotes } = await import('../src/lib/server/noted.ts');
const { mirrorView } = await import('../src/lib/server/mirror.ts');
const { toldClaim } = await import('../src/lib/server/truth/formed.ts');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const { claimByHandle, notRight } = await import('../src/lib/server/truth/bind.ts');
const { concluded, toldUuli } = await import('../src/lib/memory/known.ts');
const { careLine } = await import('../src/lib/server/picture/effects.ts');
const { sureness } = await import('../src/lib/keepers/types.ts');
const { GET: graphGet } = await import('../src/routes/api/graph/+server.ts');
const { GET: searchGet } = await import('../src/routes/api/search/+server.ts');

beforeEach(async () => {
  const db = (await memory()).db;
  await db.query(`delete from nodes`);
  await db.query(`delete from settings where key = 'mirror'`);
  await db.query(`delete from claim_links`);
  await db.query(`delete from claims`);
});

const AT = '2026-11-20T10:00:00.000Z';

/** One of Uuli's lines: its words and the handle its writer keeps it under. */
let made = 0;
function claim(prefix: 'obs' | 'mirror' | 'topic', statement: string) {
  return { prefix, statement, handle: `finding:${prefix}-${++made}` };
}

const SOURCE = { obs: 'uuli.reveal', mirror: 'uuli.mirror', topic: 'uuli.topics' } as const;

/** Keeps lines as claims the way their writer forms them, in one action. Gives their ids. */
async function keep(lines: ReturnType<typeof claim>[]): Promise<string[]> {
  const done = await apply(
    'test',
    lines.map((l) => ({
      op: 'add' as const,
      claim: {
        subject: 'self' as const,
        text: l.statement,
        source: SOURCE[l.prefix],
        force: 'states' as const,
        bound: 'sure' as const,
        confidence: 'medium' as const,
        saidAt: AT,
        handle: l.handle
      }
    }))
  );
  return done.added;
}

// A correction said "I swam it until spring, then stopped": the topic stayed, and so did "the
// lido filled your summer", since the subject was in more claims than a rare word is.
// "The wedding is my cousin's" was noted, and Memory kept asking "a close friend, or family?".
test('Memory lists a correction under what you told Uuli, by id, never as a conclusion', async () => {
  const mem = await memory();
  const wrong = claim(
    'obs',
    'Kayaking filled your summer, then stopped once pottery arrived at the lake.'
  );
  const sibling = claim(
    'obs',
    'In the summer you were a paddler. Kayaking at the lake gave way to pottery.'
  );
  const other = claim('obs', 'You make a pot every Thursday.');
  const ids = await keep([wrong, sibling, other]);
  // Each line's node names its claim, as a run keeps it.
  await mem.upsertNodes([
    {
      id: 'o:1',
      type: 'observation',
      label: wrong.statement,
      weight: 3,
      text: wrong.statement,
      facts: { claim: ids[0] }
    },
    {
      id: 'o:2',
      type: 'observation',
      label: sibling.statement,
      weight: 2,
      facts: { claim: ids[1] }
    },
    { id: 'o:3', type: 'observation', label: other.statement, weight: 1, facts: { claim: ids[2] } }
  ]);
  // "Not right?" on the line, bound by its claim's id: a line that only shares words stays.
  await notRight((await claimByHandle(wrong.handle))!.id, {
    words: 'I stopped kayaking in the spring, not for pottery. Not at the lake in summer.'
  });
  const read = async (url: string) =>
    (await (
      await graphGet({ url: new URL(url) } as unknown as Parameters<typeof graphGet>[0])
    ).json()) as { nodes: (MemoryNode & { text?: string | null })[]; edges: [] };
  const graph = await read('http://127.0.0.1/api/graph?limit=500');
  assert.deepEqual(
    toldUuli({ ...graph, kept: 0, perBucket: {} }).map((t) => t.name),
    // The user's words as they typed them: theirs, never turned into a belief of Uuli's.
    ['I stopped kayaking in the spring, not for pottery. Not at the lake in summer.']
  );
  assert.deepEqual(
    concluded({ ...graph, kept: 0, perBucket: {} }).map((t) => t.name),
    [sibling.statement, other.statement]
  );
  // How Uuli knows it no longer says the old sentence.
  const near = (await read('http://127.0.0.1/api/graph?around=o:1&depth=1')).nodes.find(
    (n) => n.id === 'o:1'
  );
  assert.equal(near?.text ?? null, null);
  assert.equal(near?.corrected, true);
});

// Eval 14 (Jodie): "Not right?" with only the first sentence ticked took the whole line away.
test('a line fixed in part keeps the sentences not ticked in Memory, bound to that claim', async () => {
  const mem = await memory();
  const line = claim('obs', 'You run the bake sale stall. You do it with Wren every month.');
  const [id] = await keep([line]);
  await mem.upsertNodes([
    { id: 'o:9', type: 'observation', label: line.statement, weight: 2, facts: { claim: id } }
  ]);
  await notRight(id as ClaimId, { wrong: [1] });
  const read = async (url: string) =>
    (await (
      await graphGet({ url: new URL(url) } as unknown as Parameters<typeof graphGet>[0])
    ).json()) as { nodes: (MemoryNode & { claim?: string })[]; edges: [] };
  const graph = await read('http://127.0.0.1/api/graph?limit=500');
  const kept = (await claimByHandle(line.handle))!;
  assert.equal(kept.text, 'You run the bake sale stall.');
  assert.deepEqual(
    concluded({ ...graph, kept: 0, perBucket: {} }).map((t) => t.name),
    ['You run the bake sale stall.']
  );
  assert.equal(graph.nodes.find((n) => n.id === 'o:9')?.claim, kept.id);
  assert.deepEqual(toldUuli({ ...graph, kept: 0, perBucket: {} }), []);
});

test('a person care in your own words loses its "you stay in touch" label', () => {
  const base = {
    id: 'people:touch:wren',
    area: 'people',
    statement: 'You stay in touch with Wren Hale',
    question: 'Does staying in touch with Wren Hale matter to you?',
    who: 'Wren Hale',
    evidence: [] as string[],
    score: 60,
    answer: null,
    skips: 0,
    ask_after: null,
    by: 'rules',
    found: AT,
    updated: AT,
    answered: AT,
    every_days: 14,
    last_done: null,
    last_seen: null,
    rest_until: null
  } satisfies Omit<Care, 'status' | 'your_words'>;
  assert.equal(
    careLine({ ...base, status: 'confirmed', your_words: null })?.short,
    'you stay in touch'
  );
  assert.equal(
    careLine({ ...base, status: 'adjusted', your_words: 'Wren is my partner. We live together.' })
      ?.short,
    ''
  );
});

// The darts results were the captain's job: the correction left the Mirror's "the league table,
// the fixtures: you're holding it together" and the headline's "you keep the scores" standing.
test('meaning search shows a corrected claim as what the user told Uuli', async () => {
  const mem = await memory();
  const wrong = claim('obs', 'label 4 is your climbing partner, the one who teases you.');
  const [id] = await keep([wrong]);
  await mem.upsertNodes([
    {
      id: 'o:9',
      type: 'observation',
      label: wrong.statement,
      weight: 1,
      embedding: SAME,
      facts: { claim: id }
    }
  ]);
  await notRight((await claimByHandle(wrong.handle))!.id, {
    words: 'label 4 is Ivo Marsh, my climbing partner at The Barn.'
  });
  const r = await searchGet({
    url: new URL('http://127.0.0.1/api/search?q=climbing')
  } as unknown as Parameters<typeof searchGet>[0]);
  const { hits } = (await r.json()) as { hits: { label: string; corrected?: true }[] };
  assert.deepEqual(
    hits.map((h) => [h.label, h.corrected]),
    [['label 4 is Ivo Marsh, my climbing partner at The Barn.', true]]
  );
});

test('a plan whose date the user moved says both dates', () => {
  const plan = {
    status: 'open',
    confidence: 'confirmed',
    found: AT,
    due_text: 'May 9',
    history: [
      { at: AT, change: 'Rhea Vos may have changed it: "Venue moved, same date"' },
      { at: AT, change: 'New date: you said so in a chat' }
    ]
  };
  assert.equal(sureness(plan as never), 'you gave a new date; their message said May 9');
  assert.equal(
    sureness({ ...plan, history: plan.history.slice(0, 1) } as never),
    'you confirmed it'
  );
});

test('the Mirror says how much the user told Uuli since its look', async () => {
  const mem = await memory();
  const insight = claim('mirror', 'Your Sundays belong to the allotment.');
  await keep([insight]);
  // What the user told Uuli after the look, kept as their claim.
  await toldClaim('Sundays are for my nan.', { now: new Date('2026-11-21T09:00:00.000Z') });
  await mem.setSetting('mirror', {
    look: [{ id: insight.handle, because: 'Sunday pages.' }],
    createdAt: AT
  });
  assert.equal((await mirrorView()).toldSince, 1);
  await mem.setSetting('mirror', {
    look: [{ id: insight.handle, because: 'Sunday pages.' }],
    createdAt: '2026-11-22T00:00:00.000Z'
  });
  assert.equal((await mirrorView()).toldSince, 0);
});
