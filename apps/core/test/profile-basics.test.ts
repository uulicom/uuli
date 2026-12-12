// The first profile's basics: no code reads who someone is or how they live from their messages
// (the reveal's AI reads their words), what stopped is marked as stopped, and a person they live
// with is never asked about as someone to stay in touch with. Every name and line is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RawItem, Topic } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('profile-basics', { closeMemory: true });

const { unsettledRoles, cueWords } = await import('#lib/server/life/relations.ts');
const { goneQuiet } = await import('#lib/server/reveal/packs.ts');
const { topicsSummary } = await import('#lib/server/topics-stage.ts');
const { summarize } = await import('#lib/server/think.ts');
const { peopleCares } = await import('#lib/server/cares/infer.ts');

const DAY = 86_400_000;
const NOW = new Date(2026, 10, 25, 12);
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

test('no message gives a cue by its words: family words, a shared home and two homes say nothing', async () => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  const at = (d: number) => ago(d).toISOString();
  const row = (id: string, conversation: string, text: string, who: string | null, d: number) => ({
    id,
    source: 'messages',
    kind: 'message',
    item: `m:${id}`,
    text,
    at: at(d),
    from_me: who === null,
    who,
    conversation,
    app: 'Messages'
  });
  await mem.upsertPassages([
    row('a1', 'c-ana', 'Are you eating at home tonight?', 'Ana Reyes', 3),
    row('a2', 'c-ana', 'Yes, back by seven', null, 3),
    row('b1', 'c-bel', 'Can we swap weekends?', 'Bel Ward', 2),
    row('b2', 'c-bel', 'Wouldn’t miss it. Thanks Mum', null, 2),
    row('g1', 'c-grp', 'Home tonight?', 'Cal Moss', 1),
    row('g2', 'c-grp', 'Late again', 'Dee Moss', 1)
  ]);
  const cues = await unsettledRoles();
  assert.equal(cues.size, 0);
  assert.equal(cueWords(undefined), '');
  assert.match(cueWords({ unsure: true }), /disagree, so never name a role/);
});

test('someone they live with is never asked about as someone to stay in touch with', () => {
  const msgs = [10, 20, 31, 42, 52].flatMap((d) => [
    { at: NOW.getTime() - d * DAY, conversation: 'ana', fromMe: false, group: false, name: 'Ana' },
    { at: NOW.getTime() - d * DAY + 60_000, conversation: 'ana', fromMe: true, group: false }
  ]);
  const touch = (rel?: string) =>
    peopleCares(msgs, NOW.getTime(), () => rel).filter((c) => c.id.startsWith('people:touch'));
  assert.equal(touch().length, 1, 'a friend is asked about');
  assert.equal(touch('partner').length, 0);
  assert.equal(touch('household').length, 0);
  assert.equal(touch('parent').length, 1, 'a parent elsewhere is asked about');
});

test('words that filled earlier months and stopped have gone quiet', () => {
  const m = (d: number, text: string) => ({ at: ago(d), kind: 'page', text });
  const quiet = goneQuiet(
    [
      m(140, 'Crown green bowls: reading the green'),
      m(130, 'Bowls club summer fixtures'),
      m(125, 'Bowls club league table'),
      m(120, 'Second-hand bowls woods'),
      // Still going: never quiet, however much it filled the summer.
      m(130, 'Canal fishing match results'),
      m(125, 'Canal fishing for roach'),
      m(120, 'Canal fishing weigh-in rules'),
      m(5, 'Canal fishing in winter')
    ],
    NOW.getTime()
  );
  assert.deepEqual(
    quiet.map((q) => q.word),
    ['bowls']
  );
  assert.equal(quiet[0].n, 4);
});

const topic = (over: Partial<Topic>): Topic => ({
  id: 'topic-x',
  sources: ['browser'],
  kinds: ['page'],
  size: 4,
  weight: 4,
  keywords: ['parkrun'],
  examples: ['Parkrun results'],
  months: {},
  hours: {},
  members: [],
  ...over
});

test('a topic that stopped months ago says so, and a live one with a quiet part says that', () => {
  const stopped = topic({
    last: ago(110).toISOString(),
    exampleLast: { 'Parkrun results': ago(110).toISOString() }
  });
  assert.match(
    topicsSummary([stopped], NOW),
    /\| stopped: nothing since 2026-08, about 4 months ago/
  );
  // Without the run's clock, no note: older summaries read as they did.
  assert.doesNotMatch(topicsSummary([stopped]), /stopped/);
  const mixed = topic({
    keywords: ['club'],
    examples: ['Angling club results', 'Bowls club fixtures'],
    last: ago(3).toISOString(),
    exampleLast: {
      'Angling club results': ago(3).toISOString(),
      'Bowls club fixtures': ago(120).toISOString()
    }
  });
  const line = topicsSummary([mixed], NOW);
  assert.match(line, /older part quiet since 2026-07: "Bowls club fixtures"/);
  assert.doesNotMatch(line, /\| stopped/);
  const live = topic({
    last: ago(3).toISOString(),
    exampleLast: { 'Parkrun results': ago(3).toISOString() }
  });
  assert.doesNotMatch(topicsSummary([live], NOW), /stopped|quiet/);
});

test('the summary says only that a role is unsettled, and nothing else about who they are', () => {
  const conv = (label: string, messages: number): RawItem => ({
    source: 'messages',
    kind: 'conversation',
    key: label,
    label,
    text: `Conversation with ${label}`,
    weight: messages,
    facts: { app: 'Messages', group: false, messages, sent: 3, named: true }
  });
  const relations = new Map([['ana reyes', { unsure: true as const }]]);
  const summary = summarize({
    items: [
      {
        source: 'messages',
        kind: 'messaging-app',
        key: 'Messages',
        label: 'Messages',
        weight: 1,
        text: 'Messages: 30'
      },
      conv('Ana Reyes', 12),
      conv('Bel Ward', 8),
      conv('Cal Moss', 6)
    ],
    entities: [],
    withheld: [],
    credential: null,
    firstName: null,
    topics: [],
    speak: (n) => (n === 'Ana Reyes' ? 'contact 1' : n === 'Bel Ward' ? 'contact 2' : 'contact 3'),
    relations
  });
  assert.match(summary, /- contact 1 in Messages: .*; what they are to the user is unsettled/);
  assert.match(summary, /- contact 2 in Messages: [^;]*$/m);
  assert.match(summary, /- contact 3 in Messages: [^;]*$/m);
});
