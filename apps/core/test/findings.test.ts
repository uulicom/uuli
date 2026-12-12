// What the reveal, the Mirror and topics form, kept as claims (truth/findings.ts; docs/decisions/
// 2026-12-07_one-truth-layer.md). A line is found again run after run by what it is about and its
// evidence, a topic by its keywords, never by its words; a correction holds and Undo brings the line
// back; the secrets check takes a finding it names. Every person, interest and site here is
// invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { ClaimId, Guardrail, Observation, Reveal } from '@uuli/contract';
import type { NodeInput, NodeRow } from '@uuli/memory';
import { useEmbedder } from '@uuli/models';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { DIM, axis } from './fake-embed.ts';

useThrowawayHome('findings', { scan: true, tmp: true });
process.env.SHELL = '/usr/bin/true';

const { memory } = await import('@uuli/memory');
const findings = await import('#lib/server/truth/findings.ts');
const { formFindings, formTopics, carryTopicIds, topicId, topicLines } = findings;
const { apply } = await import('#lib/server/truth/apply.ts');
const { formReveal } = await import('#lib/server/truth/formed.ts');
const { stableAbout } = await import('#lib/server/truth/about.ts');
const { notRight, undoChange } = await import('#lib/server/truth/bind.ts');
const { POST } = await import('../src/routes/api/guardrails/+server.ts');
const { saveRule: settingsSave, saveSwitches } = await import('#lib/api.ts');
const { BUILTIN_GUARDRAILS } = await import('@uuli/funnel');

// Each text its own direction, unless a test pins one: so only a pinned pair is alike in meaning.
const pinned = new Map<string, number[]>();
const seen = new Map<string, number>();
const vectorOf = (t: string) => {
  if (pinned.has(t)) return pinned.get(t)!;
  if (!seen.has(t)) seen.set(t, 20 + (seen.size % (DIM - 20)));
  return axis(seen.get(t)!);
};
before(() => useEmbedder(async (texts) => texts.map(vectorOf)));
after(() => useEmbedder(null));
beforeEach(async () => {
  await emptyMemory();
  pinned.clear();
});

/** These texts say one thing in other words: alike in meaning (one shared direction). */
let nextAxis = 2;
const alike = (...texts: string[]) => {
  const v = axis(nextAxis++);
  for (const t of texts) pinned.set(t, v);
};

const AT = new Date('2026-11-20T09:00:00.000Z');
const LATER = new Date('2026-12-04T09:00:00.000Z');
const LATEST = new Date('2026-12-18T09:00:00.000Z');

/** One reveal line, as the AI writes it, about these ids. */
function line(
  id: string,
  claim: string,
  about: string[],
  more: Partial<Observation> = {}
): Observation {
  return {
    id,
    claim,
    evidence: [{ source: 'browser', detail: 'pages read' }],
    why: 'invented for a test',
    confidence: 'high',
    bucket: 'making',
    about,
    ...more
  };
}

function reveal(observations: Observation[]): Reveal {
  return {
    headline: '',
    observations,
    questions: [],
    withheld: [],
    script: [],
    stats: { sources: 1, items: 1, ms: 1 },
    generatedBy: 'local',
    createdAt: AT.toISOString()
  };
}

/** One run's reveal, kept as the pipeline keeps it: findings first, then the formed reveal. */
async function run(observations: Observation[], at: Date) {
  const r = reveal(observations);
  const handles = await formFindings(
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
  return { handles, formed: await formReveal(r, handles, at) };
}

/** Every reveal claim that stands now, as handle and text. */
const standingReveal = async () =>
  (await (await memory()).claims({ sources: ['uuli.reveal'], statuses: ['standing'] }))
    .filter((c) => c.handle?.startsWith('finding:'))
    .map((c) => ({ handle: c.handle, text: c.text }));

test('forget removes an observation from the saved reveal, its chapter and spoken beats until Undo', async () => {
  const { formed } = await run([line('one', 'You coach on Saturdays.', ['activity:coaching'])], AT);
  formed.chapters = [{ id: 'week', title: 'Week', observationIds: ['one'] }];
  formed.script = [{ id: 'beat', kind: 'observation', observationId: 'one', text: 'You coach.' }];
  const { forgetLine } = await import('#lib/server/item-privacy.ts');
  const { revealNow } = await import('#lib/server/reveal/now.ts');
  const gone = await forgetLine(formed.observations[0].claimId as ClaimId);
  assert.ok(gone?.change);
  const shown = (await revealNow(formed)).reveal;
  assert.deepEqual(shown.observations, []);
  assert.deepEqual(shown.chapters?.[0].observationIds, []);
  assert.deepEqual(shown.script, []);
  await undoChange(gone.change);
  assert.equal((await revealNow(formed)).reveal.observations[0].id, 'one');
});

describe('a finding is found again by what it is about, never its words', () => {
  test('a line in new words about the same thing keeps its handle and its claim, now in its words', async () => {
    alike('You inlay wood in winter.', 'Marquetry fills your cold months.');
    const one = await run([line('o1', 'You inlay wood in winter.', ['activity:marquetry'])], AT);
    const two = await run(
      [line('o1', 'Marquetry fills your cold months.', ['activity:marquetry'])],
      LATER
    );
    assert.equal(two.handles[0], one.handles[0]);
    assert.equal(two.formed.observations[0].claimId, one.formed.observations[0].claimId);
    assert.deepEqual(await standingReveal(), [
      { handle: one.handles[0], text: 'Marquetry fills your cold months.' }
    ]);
  });

  test('a line about the same ids that says something else is a new finding (eval 12)', async () => {
    const one = await run(
      [line('o1', 'A sold-out gig matters enough that you chase a resale.', [])],
      AT
    );
    const two = await run(
      [
        line(
          'o1',
          'You used to follow a five-a-side league. Are running shoes taking its place?',
          []
        )
      ],
      LATER
    );
    assert.notEqual(two.handles[0], one.handles[0], 'same bucket and sources, another thing');
    const mem = await memory();
    const [old] = await mem.claims({ handles: [one.handles[0]!] });
    assert.equal(old.status, 'retired');
    assert.equal(
      (await mem.claims({ ids: [two.formed.observations[0].claimId as ClaimId] }))[0].text,
      'You used to follow a five-a-side league. Are running shoes taking its place?',
      'the claim says what the line shows, so a correction meets these words'
    );
  });

  test('the same words about something else are a new finding, and the old one is retired', async () => {
    const one = await run([line('o1', 'You fix bikes.', ['activity:bike-repair'])], AT);
    const two = await run([line('o1', 'You fix bikes.', ['e:harbour-ledger'])], LATER);
    assert.notEqual(two.handles[0], one.handles[0]);
    const mem = await memory();
    const [old] = await mem.claims({ handles: [one.handles[0]!] });
    assert.equal(old.status, 'retired');
    assert.deepEqual(
      (await standingReveal()).map((c) => c.handle),
      [two.handles[0]]
    );
  });

  test('a line about nothing by id continues the finding its AI named, else only the same words in its bucket', async () => {
    const sources = (...kinds: ('apps' | 'git' | 'files')[]) =>
      kinds.map((source) => ({ source, detail: 'counts' }));
    alike('Your evenings go to code.', 'You code after dinner.');
    const one = await run(
      [line('o1', 'Your evenings go to code.', [], { evidence: sources('apps', 'git') })],
      AT
    );
    // Near in meaning and from the same sources, but no id and no handle named: a new finding.
    const near = await run(
      [line('o1', 'You code after dinner.', [], { evidence: sources('apps', 'git') })],
      LATER
    );
    assert.notEqual(near.handles[0], one.handles[0], 'meaning and sources are no id');
    // The same words again, in the same bucket: the same finding.
    const again = await run(
      [line('o1', 'You code after dinner.', [], { evidence: sources('git') })],
      LATEST
    );
    assert.equal(again.handles[0], near.handles[0], 'the same words');
    // The same words in another bucket: another finding.
    const other = await run(
      [
        line('o1', 'You code after dinner.', [], {
          evidence: sources('git'),
          bucket: 'rhythm'
        })
      ],
      new Date('2027-01-01T09:00:00.000Z')
    );
    assert.notEqual(other.handles[0], again.handles[0], 'the same words in another bucket');
  });

  test('a handle the AI named is the only pair for its line; one this writer does not hold makes a new finding', async () => {
    const first = await formFindings(
      'uuli.reveal',
      [{ text: 'You keep a sketchbook.', about: [], confidence: 'high', receipts: [] }],
      AT
    );
    const named = await formFindings(
      'uuli.reveal',
      [
        {
          text: 'Drawing fills your lunch breaks.',
          about: ['activity:drawing'],
          confidence: 'high',
          receipts: [],
          continues: first[0]!
        }
      ],
      LATER
    );
    assert.equal(named[0], first[0]);
    const unknown = await formFindings(
      'uuli.reveal',
      [
        {
          text: 'You sketch on the train.',
          about: [],
          confidence: 'high',
          receipts: [],
          continues: 'finding:not-held'
        }
      ],
      LATEST
    );
    assert.notEqual(unknown[0], first[0]);
    assert.notEqual(unknown[0], 'finding:not-held');
  });

  test('one earlier finding is continued by one line only, the closer one', async () => {
    alike('You sail.', 'You crew on weekends.', 'Sailing with your dinghy club.');
    const one = await run([line('o1', 'You sail.', ['activity:sailing', 'e:p-dinghy'])], AT);
    const two = await run(
      [
        line('o1', 'You crew on weekends.', ['activity:sailing']),
        line('o2', 'Sailing with your dinghy club.', ['activity:sailing', 'e:p-dinghy'])
      ],
      LATER
    );
    assert.equal(two.handles[1], one.handles[0]);
    assert.notEqual(two.handles[0], one.handles[0]);
  });

  test('a corrected finding stays corrected: the next run leaves its line out, and Undo brings it back', async () => {
    alike('You run at dawn.', 'Dawn is when you run.', 'You run early.');
    const one = await run([line('o1', 'You run at dawn.', ['activity:running'])], AT);
    const claim = one.formed.observations[0].claimId as ClaimId;
    const done = await notRight(claim, { words: 'I run after work.' });
    const two = await run([line('o1', 'Dawn is when you run.', ['activity:running'])], LATER);
    assert.equal(two.handles[0], one.handles[0]);
    assert.deepEqual(two.formed.observations, [], 'the corrected line is left out');
    assert.ok(done.change && (await undoChange(done.change)));
    const three = await run([line('o1', 'You run early.', ['activity:running'])], LATEST);
    assert.equal(three.formed.observations[0].claimId, claim, 'the line stands again');
  });

  test('a finding gone in one run is formed again under its handle when it comes back', async () => {
    alike('You garden.', 'You grow beans.');
    const one = await run([line('o1', 'You garden.', ['activity:gardening'])], AT);
    await run([], LATER);
    assert.deepEqual(await standingReveal(), []);
    const three = await run([line('o1', 'You grow beans.', ['activity:gardening'])], LATEST);
    assert.equal(three.handles[0], one.handles[0]);
    assert.notEqual(three.formed.observations[0].claimId, one.formed.observations[0].claimId);
    assert.deepEqual(await standingReveal(), [{ handle: one.handles[0], text: 'You grow beans.' }]);
  });

  test("the Mirror's findings and the reveal's are kept apart", async () => {
    const one = await run([line('o1', 'You knit.', ['activity:knitting'])], AT);
    const [mirror] = await formFindings(
      'uuli.mirror',
      [
        {
          text: 'You knit to slow down.',
          about: ['activity:knitting'],
          confidence: 'medium',
          receipts: []
        }
      ],
      LATER
    );
    assert.ok(mirror?.startsWith('finding:'));
    assert.notEqual(mirror, one.handles[0]);
    assert.equal((await standingReveal()).length, 1, 'the reveal line still stands');
  });
});

/** A topic node as the topic stage stores it. */
function topicNode(id: string, tokens: string[], facts: Record<string, unknown> = {}): NodeRow {
  return {
    id,
    type: 'topic',
    source: null,
    kind: null,
    key: null,
    label: tokens.slice(0, 3).join(', '),
    text: '',
    bucket: null,
    weight: 4,
    at: null,
    tokens,
    fingerprint: null,
    hidden: false,
    category: null,
    facts: {
      first: '2026-09-01T12:00:00.000Z',
      last: AT.toISOString(),
      sources: 'browser',
      ...facts
    }
  } as NodeRow;
}

/** A topic node as memory takes it back: a stored row with no time of its own. */
const input = (n: NodeRow): NodeInput => ({ ...n, at: null });

/** The topic claims, by subject: their statuses in order and the latest keys. */
async function topicsNow() {
  const all = await (await memory()).claims({ sources: ['uuli.topics'] });
  const out = new Map<string, { statuses: string[]; keys: string[] }>();
  for (const c of all) {
    const t = out.get(c.subject) ?? { statuses: [], keys: [] };
    t.statuses.push(c.status);
    t.keys = c.keys ?? t.keys;
    out.set(c.subject, t);
  }
  return out;
}

describe('topics are found again by their keywords', () => {
  test('a topic keys on its top three keywords, whatever their order or the label', () => {
    const [a] = topicLines([topicNode('t:1', ['Sourdough', 'starter', 'hydration', 'oven'])], AT);
    const [b] = topicLines(
      [{ ...topicNode('t:2', ['hydration', 'sourdough', 'starter']), label: 'bread' }],
      AT
    );
    assert.equal(a.id, b.id);
    assert.deepEqual(a.keywords, ['hydration', 'sourdough', 'starter']);
    assert.equal(a.id, topicId(['hydration', 'sourdough', 'starter']));
  });

  test('a hidden topic, or one with no keywords, forms no line', () => {
    assert.deepEqual(
      topicLines(
        [{ ...topicNode('t:1', ['kite', 'wind']), hidden: true }, topicNode('t:2', [])],
        AT
      ),
      []
    );
  });

  test('a topic carries an earlier id with two shared keywords, or one and close meaning, each id once', () => {
    const held = [
      {
        id: 'old-bread',
        since: '2026-01-01T00:00:00.000Z',
        keywords: ['bread', 'sourdough', 'starter']
      },
      { id: 'old-kite', since: '2026-02-01T00:00:00.000Z', keywords: ['kite', 'string', 'wind'] }
    ];
    const next = [
      { id: 'n1', keywords: ['levain', 'sourdough', 'starter'] },
      { id: 'n2', keywords: ['bread', 'oven', 'starter'] },
      { id: 'n3', keywords: ['beach', 'kite', 'surf'] },
      { id: 'n4', keywords: ['chess', 'gambit', 'opening'] }
    ];
    const close = { next: new Map([[2, axis(3)]]), held: new Map([['old-kite', axis(3)]]) };
    const carried = carryTopicIds(next, held, close).map((t) => t.id);
    // Two topics share two keywords with the bread topic: only the first takes its id.
    assert.deepEqual(carried, ['old-bread', 'n2', 'old-kite', 'n4']);
    // One shared keyword with no close meaning never carries.
    assert.deepEqual(
      carryTopicIds(next, held).map((t) => t.id),
      ['old-bread', 'n2', 'n3', 'n4']
    );
  });

  test('a topic whose keywords drift pass after pass keeps one subject and moves its keys', async () => {
    await formTopics([topicNode('t:a', ['clay', 'glaze', 'wheel'])], AT, new Set());
    await formTopics([topicNode('t:b', ['clay', 'kiln', 'wheel'])], LATER, new Set());
    await formTopics([topicNode('t:c', ['kiln', 'raku', 'wheel'])], LATEST, new Set());
    const now = await topicsNow();
    assert.equal(now.size, 1, [...now.keys()].join(', '));
    const [t] = now.values();
    assert.deepEqual(t.statuses, ['standing']);
    assert.deepEqual(t.keys, ['kiln', 'raku', 'wheel']);
  });

  test('a topic quiet past ENDED_AFTER_DAYS ends, and one not formed ends only once its sources were read in full', async () => {
    const quietSince = new Date(LATER.getTime() - (findings.ENDED_AFTER_DAYS + 1) * 86_400_000);
    await formTopics(
      [
        topicNode('t:kite', ['kite', 'string', 'wind']),
        topicNode('t:chess', ['chess', 'gambit', 'opening'])
      ],
      AT,
      new Set()
    );
    // Formed again, but quiet for too long: it ends. Not formed, with browser not read in full: it stands.
    await formTopics(
      [topicNode('t:kite', ['kite', 'string', 'wind'], { last: quietSince.toISOString() })],
      LATER,
      new Set()
    );
    const kite = `topic:${topicId(['kite', 'string', 'wind'])}`;
    const chess = `topic:${topicId(['chess', 'gambit', 'opening'])}`;
    assert.deepEqual((await topicsNow()).get(kite)?.statuses, ['ended']);
    assert.deepEqual((await topicsNow()).get(chess)?.statuses, ['standing']);
    await formTopics([], LATEST, new Set(['browser']));
    assert.deepEqual((await topicsNow()).get(chess)?.statuses, ['ended']);
  });

  // Eval 14 (Noor): a Topic over since the summer showed in Memory with no claim, so "I don't do
  // parkrun any more [fixes n]" bound to nothing and the Topic stayed.
  test('a topic first seen already over is formed as ended, once, and a fix that names it binds', async () => {
    const mem = await memory();
    const quietSince = new Date(AT.getTime() - (findings.ENDED_AFTER_DAYS + 5) * 86_400_000);
    const node = topicNode('t:fell', ['fell', 'trail', 'summit'], {
      last: quietSince.toISOString()
    });
    await mem.upsertNodes([input(node)]);
    await formTopics([node], AT, new Set());
    await formTopics([node], LATER, new Set());
    const fell = `topic:${topicId(['fell', 'summit', 'trail'])}`;
    assert.deepEqual((await topicsNow()).get(fell)?.statuses, ['ended']);
    const { targetOf } = await import('#lib/server/truth/bind.ts');
    const t = await targetOf('topic:t:fell');
    assert.equal(t?.kind, 'claim');
    assert.equal(t?.kind === 'claim' && t.claim.subject, fell);
  });

  test("each topic node keeps its topic's id, so a line that cites the node is about the topic run after run", async () => {
    const mem = await memory();
    const pass = async (node: NodeRow, at: Date) => {
      await mem.upsertNodes([input(node)]);
      await formTopics([node], at, new Set());
    };
    await pass(topicNode('t:run1', ['clay', 'glaze', 'wheel']), AT);
    const first = await stableAbout(['t:run1']);
    await mem.deleteNodes(['t:run1']);
    await pass(topicNode('t:run2', ['clay', 'kiln', 'wheel']), LATER);
    assert.deepEqual(await stableAbout(['t:run2']), first);
    assert.deepEqual(first, [`topic:${topicId(['clay', 'glaze', 'wheel'])}`]);
  });
});

describe('a rule switched on in Settings', () => {
  /** A reveal finding as the run keeps it, under a handle of its own. */
  async function finding(text: string, source: 'uuli.reveal' | 'uuli.mirror' = 'uuli.reveal') {
    const [id] = (
      await apply('test', [
        {
          op: 'add',
          claim: {
            subject: 'self',
            text,
            source,
            force: 'states',
            bound: 'sure',
            handle: `finding:${text}`
          }
        }
      ])
    ).added;
    return id;
  }

  const standingText = async () =>
    (await (await memory()).claims({ statuses: ['standing'] })).map((c) => c.text).sort();

  const saveRule = async (body: Partial<Guardrail>) => {
    const res = await POST({
      request: new Request('http://127.0.0.1/api/guardrails', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
    return { status: res.status, body: (await res.json()) as { ok: boolean; removed?: number } };
  };

  /** A page's own save, answered by the route as the app would. */
  async function answeredByRoute<T>(save: () => Promise<T>): Promise<T> {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (path: string, init?: RequestInit) =>
      POST({
        request: new Request(`http://127.0.0.1${path}`, init)
      } as Parameters<typeof POST>[0])) as typeof fetch;
    try {
      return await save();
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  const offBuiltin = (category: Guardrail['category']): Guardrail => {
    const rule = BUILTIN_GUARDRAILS.find((g) => g.category === category);
    assert.ok(rule, `no built-in rule for ${category}`);
    return { ...rule, enabled: false };
  };

  test('a switch for a rule with no words of its own is refused, and no empty rule is saved', async () => {
    const { status } = await saveRule({ id: 'user:gone', enabled: true });
    assert.equal(status, 400);
    assert.deepEqual(await (await memory()).guardrails(), []);
  });

  test('a built-in topic switched back on at setup or in Settings deletes nothing and says nothing', async () => {
    // A finding naming a password never gets past the door: the secrets check is always on.
    assert.equal(await finding('The vault password is orchard42'), undefined);
    const health = offBuiltin('health');
    await (await memory()).saveGuardrail(health);
    await finding('Into sourdough');
    await finding('Sees a physio every week');
    assert.deepEqual(
      await answeredByRoute(() => saveSwitches([health], { [health.id]: true })),
      []
    );
    assert.deepEqual(await standingText(), ['Into sourdough', 'Sees a physio every week']);
    assert.equal(
      await answeredByRoute(() => settingsSave({ id: health.id, enabled: false })),
      null
    );
    assert.deepEqual(await standingText(), ['Into sourdough', 'Sees a physio every week']);
  });

  test('the secrets check has no switch: a save for it is refused', async () => {
    const { status } = await saveRule({ id: offBuiltin('credentials').id, enabled: false });
    assert.equal(status, 400);
  });
});
