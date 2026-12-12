// What Uuli's own claims are about, by id (truth layer; docs/decisions/2026-12-07_one-truth-
// layer.md): each line takes its ids from the evidence it cites, never from its words, and the ids
// hold from one run to the next. "Still right?" asks about Uuli's claims that share one of those ids
// with a claim just corrected, closest first and only a few, never because both are about the user.
// A Mirror insight rests on the reveal lines it came from, so correcting one hides it until it is
// written again. Every person, place and word here is invented, and the wording is new.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { ClaimId, Reveal } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { DIM, ownAxes, sameUnitVector } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('truth-about', { tmp: true });

const { memory } = await import('@uuli/memory');
const about = await import('#lib/server/truth/about.ts');
const { apply } = await import('#lib/server/truth/apply.ts');
const bind = await import('#lib/server/truth/bind.ts');
const { formReveal } = await import('#lib/server/truth/formed.ts');
const rebuild = await import('#lib/server/truth/rebuild.ts');
const { assemble, mirrorOf } = await import('#lib/server/reveal/write.ts');
const { applyLook, mirrorView, onLines, MIRROR_LOOK } = await import('#lib/server/mirror.ts');
const { formFindings, formTopics, topicId } = await import('#lib/server/truth/findings.ts');

/** A reveal's lines kept as findings, the way the run keeps them: each line's handle. */
const findingsOf = (r: Reveal, at = NOW) =>
  formFindings(
    'uuli.reveal',
    r.observations.map((o) => ({
      text: o.claim,
      about: o.about ?? [],
      confidence: o.confidence,
      receipts: o.evidence.map(({ source, detail }) => ({ source, detail })),
      bucket: o.bucket
    })),
    at
  );

before(() => {
  useEmbedder(ownAxes());
  rebuild.rebuildHold(3_600_000);
});
after(() => {
  useEmbedder(null);
  rebuild.clearRebuilds();
  rebuild.rebuildHold();
});
beforeEach(async () => {
  await emptyMemory();
  rebuild.clearRebuilds();
});

const NOW = new Date();

/** One claim of Uuli's about the user, as a writer forms it. */
async function uuli(text: string, ids: string[] = [], source = 'uuli.reveal'): Promise<ClaimId> {
  return (
    await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          about: ids,
          text,
          source: source as 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      }
    ])
  ).added[0];
}

/** Packs' tags for one read of an invented person's evidence. */
function tagsOfOneRead() {
  const cites = new about.Cites();
  const lines = {
    person: cites.tag('P', ['e:p-0b1e5c0ffee1']),
    repo: cites.tag('R', [about.projectOf('Harbour Ledger')]),
    quiet: cites.tag('Q', [about.activityOf('Marquetry')]),
    weekly: cites.tag('C', about.seriesOf('cal-7781'))
  };
  return { cites, lines };
}

/** A portrait the way the fast reveal's AI answers, citing tags and the truths a Mirror one builds on. */
const PORTRAIT = {
  chapters: [
    {
      id: 'love',
      title: 'Wood and glue',
      opener: 'Your hands are busy.',
      truths: [
        {
          spoken: 'Marquetry filled your winter evenings.',
          confidence: 'high' as const,
          because: [{ source: 'browser' as const, when: 'Feb', detail: 'veneer suppliers' }],
          about: ['Q1']
        },
        {
          spoken: 'Odalys Fenn hears from you before anyone else.',
          confidence: 'high' as const,
          because: [
            { source: 'messages' as const, when: 'Mar', detail: 'first message of the day' }
          ]
        }
      ]
    },
    {
      id: 'mirror',
      title: 'What your world says about you',
      opener: 'A pattern.',
      truths: [
        {
          spoken: 'You pick up a craft for one season, then put it down.',
          confidence: 'medium' as const,
          because: [{ source: 'browser' as const, when: 'Apr', detail: 'no veneer pages since' }],
          about: ['[q1]', 'P9'],
          rests_on: ['love-1', 'work-7']
        }
      ]
    }
  ],
  focus: { ask: 'What next?', options: ['Keep one craft'] },
  close: 'That is you.'
};

describe('about ids come from evidence', () => {
  test('a truth is about the ids behind the tags it cites, never what its words name', () => {
    const { cites, lines } = tagsOfOneRead();
    assert.deepEqual(lines, { person: '[P1]', repo: '[R1]', quiet: '[Q1]', weekly: '[C1]' });
    const reveal = assemble(null, PORTRAIT, cites.ids);
    const of = Object.fromEntries(reveal.observations.map((o) => [o.id, o.about]));
    assert.deepEqual(of['love-1'], ['activity:marquetry']);
    // It names a person in its words but cites no line: it is about nothing by id.
    assert.deepEqual(of['love-2'], []);
    // A tag the prompt never gave ("P9") names nothing.
    assert.deepEqual(of['mirror-1'], ['activity:marquetry']);
    assert.deepEqual(cites.ids.C1, ['series:cal-7781', 'routine:cal-7781']);
    // The Mirror insight rests on its own line first, then the truths it builds on that exist.
    const [insight] = mirrorOf(reveal, PORTRAIT);
    assert.deepEqual(insight.lines, ['mirror-1', 'love-1']);
    assert.deepEqual(insight.about, ['activity:marquetry']);
  });

  test('a summary reveal cites topics by the ids its topic lines give, and only those', () => {
    const known = new Set(['topic-51ab', 'topic-77cd']);
    assert.deepEqual(about.topicNodes(['topic-51ab', 'id topic-77cd', 'topic-9999', 7], known), [
      't:topic-51ab',
      't:topic-77cd'
    ]);
  });

  test('the same evidence gives the same ids in a second run, a topic by the topic it continues', async () => {
    const one = tagsOfOneRead();
    const two = tagsOfOneRead();
    assert.deepEqual(one.cites.ids, two.cites.ids);
    // A topic's node id changes between runs; the topic its topics pass continued does not.
    const mem = await memory();
    const topicNode = (id: string) => ({
      id,
      type: 'topic' as const,
      label: 'veneer, inlay, fretsaw',
      text: 'veneer inlay fretsaw',
      bucket: 'making' as const,
      weight: 4,
      tokens: ['veneer', 'inlay', 'fretsaw']
    });
    const pass = async (node: string) => {
      await mem.upsertNodes([topicNode(node)]);
      await formTopics(await mem.nodes({ type: 'topic', includeHidden: true }), NOW, new Set());
    };
    await pass('t:topic-run1');
    const first = await about.stableAbout(['t:topic-run1', 'activity:marquetry', 'self']);
    await mem.deleteNodes(['t:topic-run1']);
    await pass('t:topic-run2');
    const second = await about.stableAbout(['t:topic-run2', 'activity:marquetry']);
    const id = topicId(['fretsaw', 'inlay', 'veneer']);
    assert.deepEqual(first, [`topic:${id}`, 'activity:marquetry']);
    assert.deepEqual(second, first);
  });

  test('a reveal line kept as a claim is about its evidence, and a second run widens it, never narrows', async () => {
    const draft = (ids: string[]): Reveal =>
      ({
        headline: 'You inlay wood. Your evenings are quiet.',
        headlineRestsOn: [['love-1'], []],
        observations: [
          {
            id: 'love-1',
            claim: 'Marquetry filled your winter evenings.',
            evidence: [{ source: 'browser', detail: 'veneer suppliers' }],
            why: 'Pages.',
            confidence: 'high',
            bucket: 'making',
            chapterId: 'love',
            about: ids
          }
        ],
        questions: [],
        withheld: [],
        script: [],
        stats: { sources: 1, items: 1, ms: 1 },
        generatedBy: 'local',
        createdAt: NOW.toISOString()
      }) as Reveal;
    const form = async (r: Reveal) => formReveal(r, await findingsOf(r), NOW);
    const first = await form(draft(['activity:marquetry']));
    const id = first.observations[0].claimId as ClaimId;
    const mem = await memory();
    assert.deepEqual((await mem.claims({ ids: [id] }))[0].about, ['activity:marquetry']);
    // The headline sentence that cites it is about the same.
    const [sentence] = await mem.claims({ handles: ['headline:0'], statuses: ['standing'] });
    assert.deepEqual(sentence.about, ['activity:marquetry']);
    // Half of what it is about still shared: the same finding, widened.
    const second = await form(draft(['activity:marquetry', 'e:harbour-ledger']));
    assert.equal(second.observations[0].claimId, id, 'the same line keeps its claim');
    assert.deepEqual([...(await mem.claims({ ids: [id] }))[0].about].sort(), [
      'activity:marquetry',
      'e:harbour-ledger'
    ]);
  });
});

/**
 * Meaning by topic, for "Still right?"'s floor: a text about marquetry or veneer sits on one axis,
 * one about the harbour on another, anything else on an axis of its own.
 */
function topicMeaning() {
  const own = new Map<string, number>();
  return async (texts: string[]) =>
    texts.map((t) => {
      const i = /marquetry|veneer|inlay/i.test(t)
        ? 1
        : /harbour/i.test(t)
          ? 2
          : (own.get(t) ?? own.set(t, 10 + own.size).get(t)!);
      return Array.from({ length: DIM }, (_, j) => (j === i % DIM ? 1 : 0));
    });
}

describe('“Still right?” by about ids', () => {
  // Every text near every other: these tests read the ids alone. The floor in meaning has its own.
  before(() => useEmbedder(sameUnitVector));
  after(() => useEmbedder(ownAxes()));

  test('siblings share an about id; being about the user alone never counts', async () => {
    const fixed = await uuli('Marquetry filled your winter evenings.', ['activity:marquetry']);
    const sibling = await uuli('You keep a drawer of offcut veneers.', ['activity:marquetry']);
    // Both are about the user, and their words overlap, but they share no id.
    await uuli('Marquetry evenings, winter evenings, every evening.');
    await uuli('Your winter evenings go to the harbour ledger.', ['e:harbour-ledger']);
    // A line the user told Uuli about the same thing is asked about too (round 2, Shape B: what a
    // correction bears on is settled, told lines as well as Uuli's beliefs).
    const sand = await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          about: ['activity:marquetry'],
          text: 'I sand on Sundays.',
          source: 'you',
          force: 'settles',
          bound: 'sure'
        }
      }
    ]);
    const done = await bind.notRight(fixed, { words: 'Marquetry is all year round for me.' });
    assert.deepEqual(
      done.stillRight.map((s) => s.claim),
      [sibling, sand.added[0]]
    );
    // The user's word that replaced it is about the same thing.
    const [told] = await (
      await memory()
    ).claims({ sources: ['you'], statuses: ['standing'], touching: ['activity:marquetry'] });
    assert.ok(told);
  });

  test('the closest is asked about first: the most ids shared', async () => {
    const ids = ['activity:marquetry', 'e:p-0b1e5c0ffee1', 'series:cal-7781'];
    const fixed = await uuli('Odalys and you inlay boxes on Thursdays.', ids);
    await uuli('You buy veneer by the sheet.', [ids[0]]);
    const three = await uuli('Thursdays with Odalys are for inlay.', ids);
    const two = await uuli('Odalys sends you veneer offcuts.', ids.slice(0, 2));
    await uuli('Thursday evenings are booked.', [ids[2]]);
    const newest = await uuli('The Thursday class has a waiting list.', [ids[2]]);
    const done = await bind.notRight(fixed, { words: 'We stopped the Thursday boxes.' });
    // Every sibling is settled or asked, never skipped (round 2, Shape B); the one sharing the most
    // ids first, then the next.
    const asked = done.stillRight.map((s) => s.claim);
    assert.deepEqual(asked.slice(0, 2), [three, two]);
    assert.ok(asked.includes(newest));
  });

  test('a chat fix asks nothing by itself: its AI was given the siblings and settles them', async () => {
    const fixed = await uuli('Marquetry filled your winter evenings.', ['activity:marquetry']);
    const sibling = await uuli('You keep a drawer of offcut veneers.', ['activity:marquetry']);
    const claim = (await bind.claimById(fixed))!;
    const done = await bind.chatFix('I still do marquetry every week.', [
      { target: { kind: 'claim', claim }, tag: { lines: [2], kind: 'claim' } }
    ]);
    assert.equal(done.asking, null);
    assert.equal((await bind.claimById(sibling))?.status, 'standing');
  });

  test('on a card, every sibling sharing an id is asked, whatever it says: no meaning decides', async () => {
    useEmbedder(topicMeaning());
    try {
      const ids = ['activity:marquetry', 'e:p-0dd5a1e5c0de'];
      const fixed = await uuli('Marquetry filled your winter evenings with Odalys.', ids);
      const near = await uuli('You keep a drawer of offcut veneers.', ids);
      // About the same person only, and about something else entirely: still asked, by its id.
      const far = await uuli('Odalys is moving to the coast in spring.', [ids[1]]);
      const done = await bind.notRight(fixed, { words: 'I stopped marquetry in March.' });
      assert.deepEqual(
        done.stillRight.map((s) => s.claim),
        [near, far]
      );
    } finally {
      useEmbedder(sameUnitVector);
    }
  });

  test('two claims that read the same are asked about once', async () => {
    const ids = ['activity:marquetry'];
    const fixed = await uuli('Marquetry filled your winter evenings.', ids);
    // The reveal's line and the Mirror's copy of it: one question, not the same card twice.
    await uuli('You keep a drawer of offcut veneers.', ids, 'uuli.mirror');
    await uuli('You keep a drawer of offcut veneers.', ids);
    const done = await bind.notRight(fixed, { words: 'I stopped marquetry in March.' });
    assert.deepEqual(
      done.stillRight.map((s) => s.text),
      ['You keep a drawer of offcut veneers.']
    );
  });

  test('with no meaning on this Mac, the siblings are still asked: they are found by id', async () => {
    useEmbedder(async () => {
      throw new Error('no model');
    });
    try {
      const fixed = await uuli('Marquetry filled your winter evenings.', ['activity:marquetry']);
      const sibling = await uuli('You keep a drawer of offcut veneers.', ['activity:marquetry']);
      const done = await bind.notRight(fixed, { words: 'I stopped marquetry in March.' });
      assert.deepEqual(
        done.stillRight.map((s) => s.claim),
        [sibling]
      );
    } finally {
      useEmbedder(sameUnitVector);
    }
  });
});

describe('a Mirror insight rests on the reveal lines it came from', () => {
  let runs = 0;
  /** A fast run's reveal and Mirror, formed the way the run forms them. */
  async function fastRun() {
    const { cites } = tagsOfOneRead();
    const written = assemble(null, PORTRAIT, cites.ids);
    const reveal = await formReveal(written, await findingsOf(written), NOW);
    runs++;
    await (await memory()).saveReveal(`r:about-${runs}`, `run:about-${runs}`, reveal);
    const view = await applyLook(onLines(mirrorOf(written, PORTRAIT), reveal), NOW.toISOString());
    const line = (id: string) => reveal.observations.find((o) => o.id === id)?.claimId as ClaimId;
    return { reveal, view, line };
  }

  test('correcting a line it builds on hides it and queues one rebuild; the other lines are asked about', async () => {
    const { view, line } = await fastRun();
    const insight = view.insights[0];
    assert.equal(insight.claim, 'You pick up a craft for one season, then put it down.');
    const parts = (await (await memory()).rendering(MIRROR_LOOK))!.parts;
    assert.deepEqual(parts[0].rests_on, [insight.claimId, line('mirror-1'), line('love-1')]);
    // Every line near the user's words: the test reads which lines rest on which.
    useEmbedder(sameUnitVector);
    const done = await bind
      .notRight(line('love-1'), {
        words: 'Marquetry never stopped, I inlay every week.'
      })
      .finally(() => useEmbedder(ownAxes()));
    assert.deepEqual((await mirrorView()).insights, []);
    assert.deepEqual(rebuild.queuedRebuilds(), [MIRROR_LOOK]);
    // The Mirror chapter's own line is about the same thing: it is asked about. The hidden insight
    // is not, and the line about someone else never is.
    assert.deepEqual(
      done.stillRight.map((s) => s.claim),
      [line('mirror-1')]
    );
    // Undo brings the insight back.
    assert.ok(done.change && (await bind.undoChange(done.change)));
    assert.equal((await mirrorView()).insights.length, 1);
  });

  test('an insight that cites no line still rests on the lines about the same thing', async () => {
    const quiet = await uuli('Marquetry filled your winter evenings.', ['activity:marquetry']);
    const other = await uuli('You keep the harbour ledger.', ['e:harbour-ledger']);
    await applyLook(
      [
        {
          claim: 'Your crafts come in seasons.',
          evidence: [{ source: 'browser', detail: 'veneer pages, then none' }],
          because: 'The pages stop in spring.',
          confidence: 'medium',
          about: ['activity:marquetry']
        }
      ],
      NOW.toISOString()
    );
    const [part] = (await (await memory()).rendering(MIRROR_LOOK))!.parts;
    assert.ok(part.rests_on.includes(quiet));
    assert.ok(!part.rests_on.includes(other));
    await bind.notRight(other, { words: 'The ledger went to the treasurer.' });
    assert.equal((await mirrorView()).insights.length, 1, 'a line about something else');
    await bind.notRight(quiet, { words: 'Still at it.' });
    assert.deepEqual((await mirrorView()).insights, []);
  });

  test('a new run leaves out an insight whose line the user already replaced', async () => {
    const first = await fastRun();
    await bind.notRight(first.line('mirror-1'), { words: 'I stick with what I start.' });
    const again = await fastRun();
    assert.deepEqual(again.view.insights, []);
  });
});
