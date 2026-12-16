// Uuli's ideas: what a look sends, what code keeps of the AI's answer (ids, numbers and switches
// it can check, nothing else), and the user's answers. Over a made-up home and a stand-in for the
// user's AI. Every name is made up. docs/decisions/2026-12-10_uuli-suggests-what-it-could-do-next.md
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { AccessChoice, Reveal } from '@uuli/contract';
import type { Written } from '../src/lib/server/ideas.ts';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('ideas', { tmp: true });

/** One idea as the AI writes it, resting on the first numbered line. */
const written = (over: Partial<Written> = {}): Written => ({
  title: 'Turn the Fernbank notes into a brief',
  button: 'Draft the brief',
  why: 'You opened 9 Fernbank notes this week and none is a brief.',
  uuli_does: 'Drafts a two-page brief in Uuli Drafts.',
  fact: { value: '9', label: 'Fernbank notes this week' },
  start: { kind: 'chat', ask: 'Draft a brief from my Fernbank notes.' },
  rests_on: [1],
  confidence: 'high',
  ...over
});

const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  dir,
  `({ ideas: [${JSON.stringify(written())}, ${JSON.stringify(
    written({
      title: 'Want help planning the trip to Porto?',
      button: 'Yes, plan it',
      start: { kind: 'chat', ask: 'Plan my trip to Porto.' },
      confidence: 'low'
    })
  )}] })`
);

const ideas = await import('../src/lib/server/ideas.ts');
const { IDEA_SWITCHES } = await import('../src/lib/ideas/types.ts');
const words = await import('../src/lib/ideas/ideas.ts');
const { memory } = await import('@uuli/memory');
const { filledButton } = await import('../src/lib/keepers/filled.ts');

const ACCESS: AccessChoice = {
  aiReadsText: true,
  sources: { files: true },
  folders: [],
  agent,
  deep: { documents: true, searches: false, aiPrompts: false, fullDisk: false },
  liveReads: true,
  liveWrites: false
};

/** What a look was given: ten numbered lines, one reveal claim, one list item, one bucket. */
const given = {
  numbered: 10,
  cites: new Map([[1, 'claim-1' as never]]),
  items: new Set(['k-1']),
  buckets: new Map([['b-studio', 'Studio']])
};

test('code keeps only what it can check of an idea', () => {
  const keep = (w: Partial<Written>, access: AccessChoice | null = ACCESS) =>
    ideas.checkIdeas([written(w)], given, access);
  const [one] = keep({ bucket: 'b-studio', items: ['k-1', 'k-9'], minutes: 40 });
  assert.equal(one.title, 'Turn the Fernbank notes into a brief');
  assert.equal(one.button, 'Draft the brief');
  assert.equal(one.bucket, 'Studio');
  assert.deepEqual(one.items, ['k-1'], 'an item id it was not given is dropped');
  assert.deepEqual(one.restsOn, ['claim-1']);
  assert.equal(one.minutes, 40);
  assert.equal(one.guess, false);
  assert.equal(one.id, ideas.ideaId('Turn the Fernbank notes into a brief'));

  assert.equal(keep({ start: { kind: 'email' } }).length, 0, 'an unknown start');
  assert.equal(keep({ start: { kind: 'chat' } }).length, 0, 'a chat with no first line');
  assert.equal(keep({ rests_on: [] }).length, 0, 'an idea that cites nothing');
  assert.equal(keep({ rests_on: [11, 0] }).length, 0, 'numbers that name no line');
  assert.equal(keep({ needs: ['Let Uuli send my mail'] }).length, 0, 'a switch that is not one');
  assert.equal(keep({ bucket: 'b-none' })[0].bucket, undefined);
  assert.equal(keep({ fact: { value: '1,234,567,890 files', label: 'x' } })[0].fact, undefined);
  assert.equal(keep({ minutes: 9000 })[0].minutes, undefined);
  assert.equal(keep({ confidence: 'low' })[0].guess, true);
  assert.equal(keep({ button: 'Draft the whole client brief now' })[0].button, 'Start');
  assert.equal(keep({ start: { kind: 'organize' }, button: '' })[0].button, 'Show me the cleanup');

  // A switch already on is not needed; changing files needs reading them.
  const writes = Object.keys(IDEA_SWITCHES).find((k) => k.includes('change'))!;
  const reads = Object.keys(IDEA_SWITCHES).find((k) => k.includes('open'))!;
  assert.deepEqual(keep({ needs: [reads, writes] })[0].needs, ['liveWrites']);
  assert.deepEqual(keep({ needs: [writes] }, { ...ACCESS, liveReads: false })[0].needs, [
    'liveReads',
    'liveWrites'
  ]);

  // The same idea twice is one, an idea set aside never comes back, and six at most.
  assert.equal(ideas.checkIdeas([written(), written()], given, ACCESS).length, 1);
  const aside = new Set([ideas.ideaId('Turn the Fernbank notes into a brief')]);
  assert.equal(ideas.checkIdeas([written()], given, ACCESS, aside).length, 0);
  const many = Array.from({ length: 9 }, (_, i) => written({ title: `Idea number ${i}` }));
  assert.equal(ideas.checkIdeas(many, given, ACCESS).length, ideas.IDEAS_MAX);
});

test('Make offers only pieces Uuli can finish in this chat', () => {
  const start = { kind: 'make', piece: 'brief', topic: '  Fernbank   launch  ' };
  const keep = (fields: Partial<Written>) =>
    ideas.checkIdeas([written({ start, ...fields })], given, ACCESS);
  const [brief] = keep({ title: 'Send it', button: 'Send', uuli_does: 'Sends an email.' });
  assert.equal(brief.title, 'Draft a brief on Fernbank launch');
  assert.equal(brief.button, 'Draft it');
  assert.match(brief.does, /here in Uuli/);
  assert.deepEqual(brief.start, {
    kind: 'make',
    piece: 'brief',
    ask: 'Draft a brief on Fernbank launch. Keep the draft in this chat.'
  });
  assert.deepEqual(brief.needs, []);
  assert.doesNotMatch(ideas.abilityLines(ACCESS).join(' '), /playlist/i);
  assert.deepEqual(keep({ start: { kind: 'make' } }), []);
  assert.deepEqual(keep({ start: { ...start, topic: ' ' } }), []);
  assert.deepEqual(keep({ start: { ...start, piece: 'playlist', topic: 'coding jams' } }), []);
  assert.deepEqual(keep({ start: { ...start, ask: 'Create a Spotify playlist' } }), []);
  assert.deepEqual(keep({ needs: ['Let Uuli open files when you ask'] }), []);
  assert.deepEqual(keep({ needs: ['Let Uuli change files when you ask'] }), []);
});

test('Make gets only the selected prompt once, including after a cancelled navigation', async () => {
  for (const [id, ask] of [
    ['one', 'Draft a brief.'],
    ['two', 'Draft a plan.']
  ]) {
    await words.openMakeIdea(id, ask, async (path) => {
      assert.equal(path, '/make');
      assert.deepEqual(words.takeMakeIdea(), { id, ask, context: words.ideaContext('make:' + id) });
      assert.equal(words.takeMakeIdea(), undefined);
    });
    assert.equal(words.takeMakeIdea(), undefined);
  }
  await assert.rejects(
    words.openMakeIdea('three', 'Draft a post.', async () => {
      throw Error('cancelled');
    })
  );
  assert.equal(words.takeMakeIdea(), undefined);
});

test('what Uuli can do is said from the switches as they are', () => {
  const off = ideas.abilityLines({ ...ACCESS, liveReads: false, liveWrites: false }).join('\n');
  assert.match(off, /Off: "Let Uuli open files when you ask"/);
  assert.match(off, /Off: "Let Uuli change files when you ask"/);
  const on = ideas.abilityLines({ ...ACCESS, liveWrites: true }).join('\n');
  assert.doesNotMatch(on, /Off:/);
});

test('the card says what it does in plain words', () => {
  const i = { button: 'Make the sheet', needs: [], needsSaid: [], minutes: 20, guess: false };
  assert.equal(words.startWords(i), 'Make the sheet');
  assert.equal(words.startWords({ ...i, needs: ['liveWrites'] }), 'Turn it on and make the sheet');
  assert.equal(words.besideStart(i), 'About 20 minutes saved');
  assert.equal(words.besideStart({ ...i, minutes: 90 }), 'About 1.5 hours saved');
  assert.equal(words.besideStart({ ...i, guess: true }), "Uuli's guess");
  assert.equal(
    words.needsLine({ needsSaid: ['Let Uuli change files when you ask'] }),
    'Needs "Let Uuli change files when you ask". Starting turns it on, and you can turn it off in Settings.'
  );
  assert.equal(words.counterLine(0, 5), "Uuli's idea · 1 of 5");
  assert.equal(words.counterLine(0, 1), "Uuli's idea");
});

test("an idea's Start holds Home's filled button unless the lead is overdue", () => {
  const rest = { open: null, lead: true, draft: false, noting: 'on' as const };
  assert.equal(filledButton({ ...rest, idea: true }), 'idea');
  assert.equal(filledButton({ ...rest, idea: true, overdue: true }), 'lead');
  assert.equal(filledButton(rest), 'lead');
});

test('a look sends one request through its own gate, and the answers keep', async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  await mem.startRun('run1', {});
  await mem.saveReveal('r1', 'run1', {
    headline: 'Someone with a studio',
    observations: [],
    questions: [],
    withheld: [],
    createdAt: '2026-12-01T00:00:00.000Z'
  } as unknown as Reveal);
  await mem.setSetting('summary', 'Documents:\n- Fernbank notes, 9 this week');

  await ideas.lookForIdeas();
  const [prompt] = sent();
  for (const heading of ['What Uuli can do for them', 'Up to 6 ideas'])
    assert.ok(prompt.includes(heading), `the prompt has ${heading}`);
  assert.ok(!prompt.includes('Set aside ('), 'nothing set aside, no section');
  assert.match(prompt, /\[1\] Documents:/, 'the summary lines are numbered');
  const rows = await mem.egress({ limit: 10 });
  assert.deepEqual(
    rows.map((r) => r.purpose),
    ['ideas']
  );

  const view = await ideas.ideasView();
  assert.deepEqual(
    view.ideas.map((i) => [i.title, i.guess]),
    [
      ['Turn the Fernbank notes into a brief', false],
      ['Want help planning the trip to Porto?', true]
    ]
  );
  assert.equal(view.looking, false);
  assert.equal(sent().length, 1, 'a fresh look is not taken again');

  // Not for me sets it aside for good; Undo brings it back; Not now hides it for a week.
  const [brief, porto] = view.ideas;
  assert.ok(await ideas.answerIdea(brief.id, 'not-for-me'));
  assert.deepEqual(
    (await ideas.ideasView()).ideas.map((i) => i.id),
    [porto.id]
  );
  assert.ok(await ideas.unanswerIdea(brief.id));
  assert.equal((await ideas.ideasView()).ideas.length, 2);
  assert.ok(await ideas.answerIdea(porto.id, 'later'));
  assert.deepEqual(
    (await ideas.ideasView()).ideas.map((i) => i.id),
    [brief.id]
  );
  const weekOn = new Date(Date.now() + ideas.LATER_MS + 60_000);
  assert.equal((await ideas.ideasView(weekOn)).ideas.length, 2);

  // The next look is told what was set aside, so it moves past it.
  await ideas.answerIdea(brief.id, 'not-for-me');
  await ideas.lookForIdeas();
  const next = sent()[1];
  const aside = next.slice(next.indexOf('Set aside'));
  assert.match(aside, /Turn the Fernbank notes into a brief/);
});

test('Home leaves out old Make promises and keeps new drafts and ordinary chats', async () => {
  const mem = await memory();
  const cards = ideas.checkIdeas(
    [
      written({ title: 'Plan the fair' }),
      written({ start: { kind: 'make', piece: 'checklist', topic: 'the fair' } })
    ],
    { ...given, cites: new Map() },
    ACCESS
  );
  const legacy = {
    ...cards[1],
    id: 'old',
    title: 'Create a playlist in Spotify',
    start: { kind: 'make' }
  };
  await mem.setSetting('ideas', { at: new Date().toISOString(), ideas: [legacy, ...cards] });
  await mem.setSetting('access', ACCESS);
  assert.deepEqual(
    (await ideas.ideasView()).ideas.map((i) => i.title),
    ['Plan the fair', 'Draft a checklist for the fair']
  );
  await mem.setSetting('access', { ...ACCESS, aiReadsText: false });
  assert.deepEqual(
    (await ideas.ideasView()).ideas.map((i) => i.title),
    ['Plan the fair']
  );
});

before(async () => {
  // A memory of its own for this file: nothing from another test's run.
  await (await memory()).resetGathered();
});
