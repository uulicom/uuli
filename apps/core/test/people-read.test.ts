// Who someone is to the user is read by the reveal's AI from their own words, in any language, and
// never asked about when a line states it (eval 14: "Is it Ibou who calls you maman?", "Is this
// the person you're marrying?"). Code keeps a reading only when the words it cites are in a line
// under that person, binds it by id, and keeps it tentative until the user says yes. The Mirror's
// lines stay on the Mirror, and "becoming" never says one thing took another's place.
// docs/decisions/2026-12-08_who-someone-is-read-from-their-words.md. Every person, line and word
// here is invented.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('people-read', { tmp: true });

const { standInAgent } = await import('./stand-in-agent.ts');
// Only the relationship reader gets the direct quote. The story keeps dates in its receipts.
const { agent, sent } = standInAgent(
  join(dir, 'agent'),
  `input.includes('Je suis ton fils')
    ? {
        people: [
          { speaker: 'contact', basis: 'explicit', person: 'P1', is: 'son', said: 'Je suis ton fils et je serai là demain' },
          { speaker: 'contact', basis: 'explicit', person: 'P2', is: 'sister', said: 'you are like a sister to me' },
          { speaker: 'contact', basis: 'explicit', person: 'P9', is: 'cousin', said: 'Je suis ton fils et je serai là demain' }
        ]
      }
    : {open:'You start the day with a familiar voice.', lead:1, suggestions:[], ask:'Which morning would you keep free?', close:'Let me help you make room for that call.',
        chapters: [
          { id: 'people', title: 'Your people', opener: 'There is a rhythm to it.', opener_rests_on: [1],
            truths: [{ spoken: 'You and Oumar make time for each other.', confidence: 'high',
              about: ['P1'], because: [{ ref:1, source: 'messages', when: '2 Dec', detail: 'ski money' }] }] },
          { id: 'mirror', title: 'Mirror', opener: 'Underneath it all.', opener_rests_on: [1],
            truths: [{ spoken: 'You put other people first, even when it costs you.', confidence: 'medium',
              rests_on: ['people-1'], because: [{ref:1, source:'messages', when:'2 Dec', detail:'regular contact'}, {ref:2, source:'browser', when:'November', detail:'weekly volunteering'}] }] }
        ],
}`
);

const { memory } = await import('@uuli/memory');
await (await memory()).mergeSetting('access', { aiReadsText: true });
const { writeReveal, notMirror, PORTRAIT_SYSTEM } = await import('#lib/server/reveal/write.ts');
const { checkRelations, citedIn, heldRelations, keepRelations } =
  await import('#lib/server/reveal/relations.ts');
const { heardOf } = await import('#lib/server/reveal/packs.ts');
const { settleSlot, stillRight, undoChange } = await import('#lib/server/truth/bind.ts');

const OUMAR = 'e:p-0000000000a1';
const LENA = 'e:p-0000000000b2';

beforeEach(async () => {
  const db = (await memory()).db;
  await db.query(`delete from claim_links`);
  await db.query(`delete from claims`);
});

test('the reveal is told to read who someone is from their words, and never to ask it', () => {
  assert.match(PORTRAIT_SYSTEM, /in any language/);
  assert.match(PORTRAIT_SYSTEM, /never ask about a relationship a line states/);
  assert.match(PORTRAIT_SYSTEM, /never ask who someone is to them/);
  assert.doesNotMatch(PORTRAIT_SYSTEM, /with no word, ask/);
  assert.doesNotMatch(PORTRAIT_SYSTEM, /Is Mira family/);
  // "becoming" may say one thing ended and another began, never that one replaced the other.
  assert.match(PORTRAIT_SYSTEM, /never that one took the other's place, replaced it or led to it/);
});

test('a reading is kept only when its words are in a line under that person', () => {
  const heard = heardOf([
    { text: '### contact 1 [P1]: in WhatsApp' },
    {
      text: 'x',
      who: 'P1',
      passage: { passage: 'Je suis ton fils et je serai là demain', mine: false }
    },
    { text: 'x', who: 'P2', passage: { passage: 'Lena says the ferry is at 9', mine: false } },
    {
      text: 'x',
      who: 'P3',
      passage: { passage: 'Love you, see you at the venue contact 4', mine: true }
    }
  ]);
  assert.deepEqual(heard.P1, [
    { words: 'Je suis ton fils et je serai là demain', speaker: 'contact' }
  ]);
  const cites = { P1: [OUMAR], P2: [LENA], P3: ['e:p-0000000000c3'], R1: ['e:some-repo'] };
  const read = checkRelations(
    [
      { speaker: 'contact', basis: 'explicit', person: 'P1', is: 'son', said: 'Je suis ton fils' },
      // Words no line under that person says: never kept.
      {
        speaker: 'contact',
        basis: 'explicit',
        person: 'P2',
        is: 'sister',
        said: 'you are like a sister to me'
      },
      // A question is no reading; nor is a tag that is not a person's.
      { speaker: 'contact', basis: 'explicit', person: 'P1', is: 'son?', said: 'maman' },
      { speaker: 'contact', basis: 'explicit', person: 'R1', is: 'boss', said: 'Lena says' },
      // The gate's label for a name splits the quote; the rest must be there.
      {
        speaker: 'contact',
        basis: 'explicit',
        person: 'P3',
        is: 'fiancée',
        said: 'see you at the venue Kavya'
      }
    ],
    cites,
    heard
  );
  assert.deepEqual(read, [{ persons: [OUMAR], is: 'son', said: 'Je suis ton fils' }]);
  assert.equal(
    citedIn(
      'see you at the venue contact 4',
      heard.P3.map((l) => l.words)
    ),
    true
  );
  assert.equal(
    citedIn(
      'maman',
      heard.P2.map((l) => l.words)
    ),
    false
  );
});

test('a reading is tentative until the user says yes, and their word is never formed over', async () => {
  const at = new Date('2026-12-08T10:00:00Z');
  await keepRelations([{ persons: [OUMAR], is: 'son', said: 'Je suis ton fils' }], at);
  const [read] = await (await memory()).claims({ subjects: [OUMAR] });
  assert.equal(read.slot, 'person.relation');
  assert.equal(read.force, 'tentative');
  assert.equal(read.source, 'uuli.reveal');
  assert.deepEqual((await heldRelations([OUMAR])).get(OUMAR), {
    relation: 'son',
    mine: false,
    claim: read.id,
    said: 'Je suis ton fils'
  });
  // The same reading again changes nothing.
  assert.equal(
    await keepRelations([{ persons: [OUMAR], is: 'son', said: 'Je suis ton fils' }], at),
    null
  );

  // "Yes, that's right": the user's word holds, and a later reading never replaces it.
  const yes = await settleSlot(OUMAR, 'person.relation', { relation: 'son' });
  assert.equal((await heldRelations([OUMAR])).get(OUMAR)?.mine, true);
  assert.equal(
    await keepRelations([{ persons: [OUMAR], is: 'nephew', said: 'Je suis ton fils' }], at),
    null
  );
  assert.equal((await heldRelations([OUMAR])).get(OUMAR)?.relation, 'son');
  // Undo puts the guess back.
  await undoChange(yes.change!);
  assert.equal((await heldRelations([OUMAR])).get(OUMAR)?.mine, false);

  // "Not right": the guess goes, and the next run does not form it again.
  await keepRelations([{ persons: [LENA], is: 'sister', said: 'ferry' }], at);
  const lena = (await heldRelations([LENA])).get(LENA)!;
  await stillRight(lena.claim as `c:${string}`, false);
  assert.equal((await heldRelations([LENA])).get(LENA), undefined);
  assert.equal(await keepRelations([{ persons: [LENA], is: 'sister', said: 'ferry' }], at), null);
});

test('the reveal reads who a person is from their line, and the Mirror stays off Memory', async () => {
  const passage = 'Je suis ton fils et je serai là demain';
  const written = await writeReveal(agent, {
    profile: ['A made-up Mac'],
    packs: [
      {
        id: 'people',
        kind: 'pattern',
        angle: 'The people they talk with one to one',
        lines: [
          {
            text: '### contact 1 [P1]: in WhatsApp across four weeks',
            scope: 'subject',
            person: 'P1'
          },
          {
            text: passage,
            person: 'P1',
            passage: { passage, mine: false, message: true, head: 'contact' }
          },
          { text: 'Weekly volunteering across four weeks', scope: 'subject' }
        ],
        chars: 200
      }
    ],
    chars: 200,
    withheld: [],
    ms: { scan: 0, build: 0 },
    scanned: 0,
    cites: { P1: [OUMAR], P2: [LENA] },
    momentTags: [],
    heard: {
      P1: [{ words: passage, speaker: 'contact' }],
      P2: [{ words: 'Lena says the ferry is at 9', speaker: 'contact' }]
    }
  });
  assert.ok(written);
  assert.deepEqual(written.relations, [{ persons: [OUMAR], is: 'son', said: passage }]);
  assert.equal(sent().length, 2, 'one storyteller and one relationship reader');
  const story = sent().find((s) => s.includes('Eligible lead refs'))!;
  assert.match(story, /subject 1/);
  assert.ok(!story.includes(passage));
  assert.ok(sent().some((s) => s.includes(passage) && s.includes('[P1]')));
  const script = written.reveal.script;
  assert.equal(script[0].text, 'You start the day with a familiar voice.');
  assert.equal(script[1].text, 'There is a rhythm to it.');
  assert.equal(script.at(-2)?.text, 'Which morning would you keep free?');
  assert.equal(script.at(-1)?.text, "I'm here to help you make room for that call.");
  assert.ok(script.every((b) => !b.text.includes('2 Dec')));
  assert.match(written.reveal.observations[0].evidence[0].detail, /2 Dec/);
  // The Mirror line plays in the reveal and goes to the Mirror, never to What Uuli worked out.
  const mirror = written.reveal.observations.filter((o) => o.chapterId === 'mirror');
  assert.equal(mirror.length, 1);
  assert.equal(written.mirror.length, 1);
  assert.deepEqual(
    written.reveal.observations.filter(notMirror).map((o) => o.chapterId),
    ['people']
  );
});

test('a greeting, a third-party mention and a quote credited to the wrong speaker cannot set a role', () => {
  const heard = heardOf([
    { who: 'P1', text: '', passage: { passage: 'Thanks, Papa', mine: false } },
    { who: 'P1', text: '', passage: { passage: 'My father will drive', mine: true } },
    { who: 'P1', text: '', passage: { passage: 'You are my spouse', mine: true } }
  ]);
  const cites = { P1: [LENA] };
  assert.deepEqual(
    checkRelations(
      [
        { person: 'P1', is: 'father', said: 'Papa', speaker: 'contact', basis: 'address' },
        { person: 'P1', is: 'father', said: 'My father', speaker: 'user', basis: 'third_party' },
        {
          person: 'P1',
          is: 'spouse',
          said: 'You are my spouse',
          speaker: 'contact',
          basis: 'explicit'
        }
      ],
      cites,
      heard
    ),
    []
  );
  assert.equal(
    checkRelations(
      [
        {
          person: 'P1',
          is: 'spouse',
          said: 'You are my spouse',
          speaker: 'user',
          basis: 'explicit'
        }
      ],
      cites,
      heard
    )[0]?.is,
    'spouse'
  );
});
