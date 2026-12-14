import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  firstPersonClose,
  guessesRelationship,
  reviewSummary
} from '#lib/server/reveal/narration.ts';
import { assemble, checkClaims, type PortraitOut } from '#lib/server/reveal/write.ts';

test('a nickname, a family question and a shared household are not a story', () => {
  for (const text of [
    'The person you call Pops checks in after practice.',
    'You coordinate the pickups. Is he your partner, the kids’ dad?',
    'The person you share a home with also designs the set.',
    'Your circle includes the home you share and the team you coach.',
    'Casey lives with you and checks the lights.'
  ])
    assert.ok(guessesRelationship(text), text);
  for (const text of [
    'You and Casey check the lights together.',
    'Lee is the person you call when a show falls through.',
    'Your partner Ari is the first to read a draft.',
    'You share a home office design with the team.'
  ])
    assert.ok(!guessesRelationship(text), text);
});

test('the close keeps the specific thought and offers help in Uuli’s voice', () => {
  assert.equal(
    firstPersonClose('You make room for rehearsals. Let me help you protect that time.'),
    "You make room for rehearsals. I'm here to help you protect that time."
  );
  assert.equal(
    firstPersonClose('I can help you find the next rehearsal slot.'),
    'I can help you find the next rehearsal slot.'
  );
  assert.equal(
    firstPersonClose('Let me help with your own week too.'),
    "I'm here to help you with your own week too."
  );
  assert.equal(firstPersonClose('See you soon.'), "I'm here to help you with your own week too.");
});

test('the summary does not speak a dropped claim or leave its chapter or headline', () => {
  const result = reviewSummary({
    observations: [
      {
        id: 'a',
        claim: 'You and Jo plan the next rehearsal.',
        confidence: 'high',
        bucket: 'work',
        why: '',
        evidence: []
      }
    ],
    headline: 'You always have company.',
    headlineRestsOn: [['a']],
    chapters: [{ id: 'c', title: 'After hours', observationIds: ['a'] }],
    questions: ['Is Jo your spouse?'],
    script: [
      { id: '1', kind: 'chapter', chapterId: 'c', text: 'After hours.' },
      {
        id: '2',
        kind: 'observation',
        chapterId: 'c',
        observationId: 'a',
        text: 'You live together and plan the next rehearsal.'
      },
      { id: '3', kind: 'close', text: 'Let me help with rehearsal.' }
    ]
  });
  assert.equal(result.observations.length, 0);
  assert.equal(result.chapters.length, 0);
  assert.equal(result.headline, '');
  assert.deepEqual(result.questions, []);
  assert.deepEqual(
    result.script.map((b) => b.text),
    ["I'm here to help you with rehearsal."]
  );
});

test('a person tag is valid only on a cited line and a bridge cannot revive an assumption', () => {
  const truth = (spoken: string, about: string[]) => ({
    spoken,
    confidence: 'high' as const,
    about,
    because: [{ ref: 1, source: 'messages' as const, when: 'two weeks', detail: 'rehearsals' }]
  });
  const portrait: PortraitOut = {
    focus: { ask: 'What next?', options: [] },
    close: 'I can help.',
    chapters: [
      {
        id: 'people',
        title: 'The cast',
        opener: 'You live together.',
        opener_rests_on: [3],
        truths: [
          truth('The person you share a home with runs rehearsals.', ['P1']),
          truth('A different person runs rehearsals.', ['P2']),
          truth('You and Jo discuss rehearsals.', ['P1', 'P2'])
        ]
      }
    ]
  };
  const [chapter] = checkClaims(
    portrait,
    new Set(),
    new Set(),
    new Map([[1, 'subject']]),
    undefined,
    new Map([[1, 'P1']])
  ).chapters;
  assert.deepEqual(
    chapter.truths.map((t) => t.about),
    [['P1']]
  );
  assert.equal(chapter.opener, '');
});

test('the Mirror names itself once, keeps a grounded bridge and needs a reflection', () => {
  const chapter = {
    id: 'mirror',
    title: 'After rehearsal',
    opener: 'I keep coming back to the spare chair.',
    truths: [
      { spoken: 'I wonder who makes room for you.', confidence: 'medium' as const, because: [] }
    ]
  };
  const portrait = {
    focus: { ask: 'What next?', options: [] },
    close: 'I can help.',
    chapters: [chapter]
  };
  const result = assemble(null, portrait);
  assert.equal(result.chapters?.[0].title, 'The Mirror');
  assert.equal(
    result.script[1].text,
    'I call this the Mirror. I keep coming back to the spare chair.'
  );
  chapter.opener = 'Here is the Mirror.';
  assert.equal(assemble(null, portrait).script[1].text, chapter.opener);
  chapter.truths = [];
  assert.ok(!assemble(null, portrait).script.some((b) => b.chapterId === 'mirror'));
});
