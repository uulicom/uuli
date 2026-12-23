// Learn from you: what an edit, an Undo or "This matters more" teaches, a lesson strengthened by
// repeats, and one taken back that is not learned again for 30 days. Then What your AI hears about
// you: the summary who_am_i sends, That's wrong on one of its lines, and its Undo.
import assert from 'node:assert/strict';
import { claimFor, seedBeliefs } from './claims-seed.ts';
import { after, mock, test } from 'node:test';
import type { Reveal } from '@uuli/contract';
import { namesOff, useThrowawayHome } from './home.ts';
import { call } from './mcp-call.ts';

useThrowawayHome('lessons');

const NOW = new Date(2026, 10, 25, 14, 0);
const DAY = 86_400_000;

test('what an edit teaches: a cut sign-off, a cut greeting, a much shorter reply', async () => {
  const { editLesson } = await import('../src/lib/server/lessons/index.ts');
  assert.equal(editLesson('Same text.', 'Same text.', 'Marco'), null);
  const signOff = editLesson(
    'Added slide 7. Deck is in the folder. Hope that helps!',
    'Added slide 7. Deck is in the folder.',
    'Marco Bell'
  );
  assert.equal(signOff?.text, '"Hope that helps!" is not how you sign off');
  assert.equal(signOff?.effect.voice, 'Never end with "Hope that helps!".');
  const greeting = editLesson('Hi Marco, added slide 7.', 'Added slide 7.', 'Marco Bell');
  assert.equal(greeting?.text, 'No greeting in replies to Marco');
  const short = editLesson(
    'Added the pricing slide as slide 7 with all three new tiers. The deck is in the Halden folder. Shout if the board needs a PDF too, happy to make one tonight.',
    'Slide 7 is in. Deck is in the Halden folder.',
    'Marco Bell'
  );
  assert.equal(short?.text, 'Replies to Marco stay short');
});

test('a repeat strengthens a lesson; Not right stops it for 30 days', async () => {
  const { memory } = await import('@uuli/memory');
  const lessons = await import('../src/lib/server/lessons/index.ts');
  const { readPicture } = await import('../src/lib/server/picture/index.ts');
  // What a close lesson does is the check its picture line carries.
  const closeChecks = async () =>
    (await readPicture()).lines.flatMap((l) => l.effects.filter((e) => e.kind === 'close-check'));
  const input = lessons.closeLesson('June Park', 'support');
  assert.equal(input.text, 'Your AI checks with you before closing problem reports from June');
  const one = await lessons.learn(input, NOW);
  assert.equal(one?.count, 1);
  const two = await lessons.learn(input, NOW);
  assert.equal(two?.count, 2);
  assert.deepEqual(await closeChecks(), [
    { kind: 'close-check', itemKind: 'support', who: 'June Park' }
  ]);
  assert.equal(await lessons.unlearn(one!.id, NOW), true);
  assert.deepEqual(await closeChecks(), []);
  assert.equal(await lessons.learn(input, new Date(NOW.getTime() + 10 * DAY)), null, 'resting');
  const back = await lessons.learn(input, new Date(NOW.getTime() + 31 * DAY));
  assert.equal(back?.count, 1, 'learned afresh after a month');
  assert.equal((await lessons.learnedThisWeek(new Date(NOW.getTime() + 31 * DAY))).length, 1);
  const order = lessons.orderLesson('Nora', null);
  assert.equal(order?.text, 'Things from Nora rank higher');
  assert.equal(lessons.orderLesson(null, null), null);
  await (await memory()).db.query(`delete from lessons`);
});

test('a question skipped twice rests, said back as a lesson', async () => {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const { restedQuestion } = await import('../src/lib/server/lessons/actions.ts');
  await store.syncInferred(
    [
      {
        id: 'time:evenings',
        area: 'time',
        statement: 'Evenings after 5:30 are yours',
        question: 'q?',
        evidence: [],
        score: 70
      }
    ],
    NOW
  );
  await store.answerCare('time:evenings', 'skip', NOW);
  assert.equal(await restedQuestion('time:evenings', NOW), null, 'one skip teaches nothing');
  await store.answerCare('time:evenings', 'skip', NOW);
  assert.equal(
    (await restedQuestion('time:evenings', NOW))?.text,
    'No more questions about "your evenings" for a month'
  );
  const db = (await memory()).db;
  await db.query(`delete from cares`);
  await db.query(`delete from lessons`);
});

test('What matters lists every lesson still in force from before this week, and Not right takes one back', async () => {
  const { memory } = await import('@uuli/memory');
  const lessons = await import('../src/lib/server/lessons/index.ts');
  const route = await import('../src/routes/api/lessons/+server.ts');
  type Read = { lessons: { id: string }[]; older: { id: string }[] };
  const read = async () => (await (await route.GET()).json()) as Read;
  const ids = (ls: { id: string }[]) => ls.map((l) => l.id);
  // The route reads the clock itself, so the lessons are dated from it.
  const tenDaysAgo = new Date(Date.now() - 10 * DAY);
  const followed = await lessons.learn(lessons.closeLesson('June Park', 'support'), tenDaysAgo);
  const takenBack = await lessons.learn(lessons.orderLesson('Nora', null)!, tenDaysAgo);
  assert.equal(await lessons.unlearn(takenBack!.id, tenDaysAgo), true);
  const thisWeek = await lessons.learn(
    lessons.editLesson('Hi Marco, added slide 7.', 'Added slide 7.', 'Marco Bell')!
  );

  const before = await read();
  assert.deepEqual(ids(before.lessons), [thisWeek!.id], "this week's list is unchanged");
  assert.deepEqual(
    ids(before.older),
    [followed!.id],
    "older holds the lesson still in force, not the undone one or this week's"
  );

  const res = await route.POST({
    request: new Request('http://127.0.0.1/api/lessons', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: followed!.id, undo: true })
    })
  } as Parameters<typeof route.POST>[0]);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(ids((await read()).older), [], 'Not right takes it off the older list');
  await (await memory()).db.query(`delete from lessons`);
});

type View = import('../src/lib/server/person-model.ts').PersonModelView;
type WrongUndo = import('../src/lib/server/corrections.ts').WrongUndo;

/** who_am_i's answer as the connected AI reads it, through the real handler and token. */
async function whoAmI(): Promise<{ heading: string; lines: string[] }[]> {
  const text = await call('who_am_i');
  // The fence's rules, when an invite goes, come before the answer.
  return (JSON.parse(text.split('\n\n').at(-1) ?? '') as { about: [] }).about;
}

const sentLines = async () => (await whoAmI()).flatMap((p) => p.lines);

/** What your AI hears about you, as What matters reads it. */
async function heard(): Promise<View> {
  const route = await import('../src/routes/api/person-model/+server.ts');
  return (await (await route.GET()).json()) as View;
}

async function post(body: unknown): Promise<{ ok: true; undo?: WrongUndo }> {
  const route = await import('../src/routes/api/person-model/+server.ts');
  const res = await route.POST({
    request: new Request('http://127.0.0.1/api/person-model', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  } as Parameters<typeof route.POST>[0]);
  return (await res.json()) as { ok: true; undo?: WrongUndo };
}

/** That's wrong on the one line What matters shows with these words, and what its Undo needs. */
async function sayWrong(has: string): Promise<WrongUndo> {
  const line = (await heard()).parts.flatMap((p) => p.lines).find((l) => l.text.includes(has));
  assert.ok(line?.ref, `no line to correct says ${has}`);
  const { undo } = await post({ wrong: line.ref });
  assert.ok(undo);
  return undo;
}

/** who_am_i answers only once Uuli has met the user. */
async function met() {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  if (await mem.latestReveal()) return;
  await mem.saveReveal('hears-reveal', 'hears-run', {
    headline: 'Someone who fires pots.',
    observations: [],
    questions: [],
    withheld: [],
    script: [],
    stats: { sources: 0, items: 0, ms: 0 },
    generatedBy: 'local',
    createdAt: '2026-11-01T00:00:00.000Z'
  } satisfies Reveal);
}

test('What matters displays only the sealed counts when full text is off', async () => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  await met();
  for (const privateMode of [true, false]) {
    await mem.mergeSetting('access', { privateMode, aiReadsText: false });
    const summary = await heard();
    assert.equal(summary.met, true);
    assert.deepEqual(summary.parts, []);
    assert.equal(summary.left.length, 1);
    assert.match(summary.left[0], /^Full text is turned off\..*Only counts are available\.$/);
  }
});

test("What your AI hears shows what who_am_i sends, and Undo on That's wrong puts the claim back", async (t) => {
  await namesOff(t);
  const { memory } = await import('@uuli/memory');
  const { claimById } = await import('../src/lib/server/truth/bind.ts');
  const { standing } = await import('../src/lib/server/truth/now.ts');
  const mem = await memory();
  await mem.mergeSetting('access', { aiReadsText: true });
  const tennis = async () => (await claimById(claimFor('b:tennis')!))?.status;
  await met();
  // A person Uuli noted: the MCP exit says them as a contact number, so a summary built before
  // the seal would say the name and differ.
  await mem.upsertNodes([
    { id: 'e:marco', type: 'entity', label: 'Marco Diaz', facts: { kind: 'person' } }
  ]);
  const at = new Date(2026, 10, 1).toISOString();
  await seedBeliefs([
    {
      id: 'b:tennis',
      statement: 'Plays tennis with Marco Diaz on Sundays',
      about: [],
      kind: 'fact',
      confidence: 'high',
      status: 'confirmed',
      evidence: ['ev:photos', 'ev:calendar'],
      since: at,
      lastConfirmed: at,
      receipts: [],
      by: 'uuli.reveal'
    }
  ]);
  assert.equal(await tennis(), 'standing');

  const view = await heard();
  assert.equal(view.met, true);
  const shown = view.parts.flatMap((p) => p.lines.map((l) => l.text));
  assert.deepEqual(shown, await sentLines(), 'the screen shows what the AI gets, line for line');
  assert.deepEqual(
    view.parts.map((p) => p.heading),
    (await whoAmI()).map((p) => p.heading)
  );
  assert.ok(shown.some((l) => /Plays tennis with contact \d+ on Sundays/.test(l)));
  assert.ok(
    !shown.some((l) => l.includes('Marco')),
    'the name never shows where the AI hears none'
  );

  const undo = await sayWrong('Plays tennis');
  assert.equal(await tennis(), 'superseded', "the user's word replaced it");
  assert.ok(
    !(await sentLines()).some((l) => l.includes('Plays tennis')),
    'out of who_am_i at once'
  );
  assert.ok(
    !(await heard()).parts.some((p) => p.lines.some((l) => l.text.includes('Plays tennis')))
  );

  // Only a line the summary sends now can be marked wrong, and an Undo naming a change that never
  // happened puts nothing back.
  const refused = (status: number) => (e: unknown) => (e as { status?: number }).status === status;
  await assert.rejects(post({ wrong: { line: 'A line Uuli never sent' } }), refused(409));
  assert.ok(
    !(await standing({ sources: ['you'] })).some((c) => c.text.includes('A line Uuli never sent'))
  );
  assert.ok('change' in undo);
  await assert.rejects(post({ undo: { change: undo.change + 1000 } }), refused(409));
  assert.equal(await tennis(), 'superseded', 'a forged Undo changes nothing');

  assert.deepEqual(await post({ undo }), { ok: true });
  assert.equal(await tennis(), 'standing', 'back as it stood');
  assert.ok((await sentLines()).some((l) => /^Plays tennis with contact \d+ on Sundays$/.test(l)));

  await mem.db.query(`delete from claims where handle = $1`, ['b:tennis']);
  await mem.db.query(`delete from nodes where id = 'e:marco'`);
});

test("Undo on That's wrong gives a care back its answer, its words, its skips and its rest", async () => {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const mem = await memory();
  await mem.mergeSetting('access', { aiReadsText: true });
  await met();
  const q = { question: 'q?', evidence: [] };
  await store.syncInferred([
    { id: 'time:mornings', area: 'time', statement: 'Mornings are for deep work', score: 70, ...q },
    { id: 'joys:kiln', area: 'joys', statement: 'The kiln matters to you', score: 90, ...q }
  ]);
  // One confirmed for most days in their own words; one Uuli is sure of, its question skipped.
  assert.equal(
    (await store.sayItBetter('time:mornings', 'Mornings until eleven are mine')).ok,
    true
  );
  assert.equal(await store.answerCare('time:mornings', 'most'), true);
  assert.equal(await store.answerCare('joys:kiln', 'skip'), true);
  const care = async (id: string) => (await store.listCares()).find((c) => c.id === id);
  const stood = (c: Awaited<ReturnType<typeof care>>) =>
    c && {
      status: c.status,
      answer: c.answer,
      your_words: c.your_words,
      answered: c.answered,
      skips: c.skips,
      ask_after: c.ask_after
    };
  const before = {
    mornings: stood(await care('time:mornings')),
    kiln: stood(await care('joys:kiln'))
  };
  assert.equal(before.mornings?.answer, 'most');
  assert.equal(before.kiln?.skips, 1);
  assert.ok(before.kiln?.ask_after, 'the skipped question rests');

  for (const [id, has] of [
    ['time:mornings', 'Mornings until eleven'],
    ['joys:kiln', 'kiln']
  ] as const) {
    const undo = await sayWrong(has);
    const { rows } = await mem.db.query<{ status: string }>(
      `select status from cares where id = $1`,
      [id]
    );
    assert.equal(rows[0]?.status, 'declined');
    assert.ok(!(await sentLines()).some((l) => l.includes(has)), `${id} still sent`);
    assert.deepEqual(await post({ undo }), { ok: true });
    assert.ok(
      (await sentLines()).some((l) => l.includes(has)),
      `${id} not sent again`
    );
  }
  assert.deepEqual(
    { mornings: stood(await care('time:mornings')), kiln: stood(await care('joys:kiln')) },
    before
  );
  await mem.db.query(`delete from cares`);
});

test("Undo on That's wrong on an app time line takes the not-true line away again", async () => {
  const { memory } = await import('@uuli/memory');
  const { EMBEDDING_DIMS, useEmbedder } = await import('@uuli/models');
  const mem = await memory();
  await met();
  // The not-true line is kept with its vector, so a never-store rule holds it by meaning too.
  useEmbedder(async (texts) => texts.map(() => new Array(EMBEDDING_DIMS).fill(0.05)));
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 25, 12) });
  try {
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, minutes) values
       ('hears-focus', $1, 'apps', 'Xcode', 'focus', 'Xcode', 90)`,
      [new Date(2026, 10, 17, 10).toISOString()]
    );
    const xcode = (await sentLines()).find((l) => l.startsWith('Xcode: '));
    assert.ok(xcode, "last week's app time is sent");

    const { standing } = await import('../src/lib/server/truth/now.ts');
    const notRightLines = async () =>
      (await standing({ sources: ['you'] })).filter((c) => c.text.endsWith(xcode));
    const undo = await sayWrong('Xcode: ');
    assert.ok('change' in undo);
    // Kept as the user's claim that the line is not right, with no words of their own.
    const [told] = await notRightLines();
    assert.equal(told?.text, `You said this is not right: ${xcode}`);
    assert.equal(told?.words, null);
    assert.ok(!(await sentLines()).includes(xcode), 'out of who_am_i at once');

    assert.deepEqual(await post({ undo }), { ok: true });
    assert.deepEqual(await notRightLines(), [], 'the not-right line is gone, not reopened');
    assert.ok((await sentLines()).includes(xcode), 'who_am_i sends the line again');
  } finally {
    mock.timers.reset();
    useEmbedder(null);
    await mem.db.query(`delete from moments where id like 'hears-%'`);
  }
});

// The section on the page: what it shows and what its That's wrong and Undo send, through
// `ai-hears.ts` with the page's own requests answered by the route.
const toasts: { text: string; undo?: () => void | Promise<void> }[] = [];
mock.module('#lib/ui/toast.svelte.ts', {
  namedExports: {
    toast: (text: string, undo?: () => void | Promise<void>) => void toasts.push({ text, undo })
  }
});

/** Runs `run` with the page's requests to `/api/person-model` answered by the route, as the server would. */
async function withRoute<T>(run: () => Promise<T>): Promise<T> {
  const route = await import('../src/routes/api/person-model/+server.ts');
  const real = globalThis.fetch;
  globalThis.fetch = (async (path: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(path), '/api/person-model');
    try {
      if (init?.method === 'POST') {
        const request = new Request('http://127.0.0.1/api/person-model', init);
        return await route.POST({ request } as Parameters<typeof route.POST>[0]);
      }
      return await route.GET();
    } catch (e) {
      // A refusal (`error(409)`) is thrown; the server answers it with its status.
      const status = (e as { status?: number }).status;
      if (status) return new Response(null, { status });
      throw e;
    }
  }) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

/** The section's rows, as the page reads them. */
async function shownRows() {
  const { heardOf, personModel } = await import('../src/lib/matters/ai-hears.ts');
  const heard = heardOf(await personModel());
  assert.equal(heard.shows, 'summary');
  return heard.shows === 'summary' ? heard.parts.flatMap((p) => p.rows) : [];
}

/** A reveal line two sources confirmed, kept as its claim. */
async function believe(id: string, statement: string) {
  const at = new Date(2026, 10, 1).toISOString();
  await seedBeliefs([
    {
      id,
      statement,
      about: [],
      kind: 'fact',
      confidence: 'high',
      status: 'confirmed',
      evidence: ['ev:photos', 'ev:calendar'],
      since: at,
      lastConfirmed: at,
      receipts: [],
      by: 'uuli.reveal'
    }
  ]);
}

test('What matters shows the text limit without trying to parse a private summary', async () => {
  const { memory } = await import('@uuli/memory');
  const { heardOf } = await import('../src/lib/matters/ai-hears.ts');
  const mem = await memory();
  await met();
  await believe('b:orchard', 'Planted a plum tree');
  await mem.mergeSetting('access', { aiReadsText: false });
  try {
    const view = await heard();
    assert.deepEqual(view, {
      met: true,
      countsOnly: true,
      parts: [],
      left: [view.left[0]],
      held: false
    });
    assert.match(view.left[0], /^Full text is turned off\..*Only counts are available\.$/);
    assert.doesNotMatch(JSON.stringify(view), /plum tree/);
    assert.deepEqual(heardOf(view), { shows: 'counts' });
  } finally {
    await mem.mergeSetting('access', { aiReadsText: true });
  }
});

test("the section shows who_am_i's parts line for line, That's wrong on each line that has one, and says when it could not read", async () => {
  const { memory } = await import('@uuli/memory');
  const { heardOf, personModel, yourHeading } = await import('../src/lib/matters/ai-hears.ts');
  const mem = await memory();
  await met();
  await believe('b:glaze', 'Mixes her own glazes');
  try {
    await withRoute(async () => {
      const heard = heardOf(await personModel());
      assert.ok(heard.shows === 'summary');
      assert.deepEqual(
        heard.parts.map((p) => ({ heading: p.heading, lines: p.rows.map((r) => r.text) })),
        (await whoAmI()).map((p) => ({ ...p, heading: yourHeading(p.heading) })),
        'the section shows what the AI gets, under its headings said to the user'
      );
      const row = heard.parts.flatMap((p) => p.rows).find((r) => r.text === 'Mixes her own glazes');
      assert.deepEqual(row, {
        text: 'Mixes her own glazes',
        theirs: false,
        wrong: { claim: claimFor('b:glaze') }
      });
    });
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;
    try {
      assert.deepEqual(heardOf(await personModel()), { shows: 'failed' }, 'never an empty summary');
    } finally {
      globalThis.fetch = real;
    }
    assert.deepEqual(heardOf({ met: false, parts: [], left: [], held: false }), { shows: 'unmet' });
  } finally {
    await mem.db.query(`delete from claims where handle = $1`, ['b:glaze']);
  }
});

test('the section speaks to the user: their headings, names for contacts, and what did not fit in words', async () => {
  const { heardOf, leftLine } = await import('../src/lib/matters/ai-hears.ts');
  const heard = heardOf(
    {
      met: true,
      parts: [
        {
          heading: 'What Uuli believes',
          lines: [{ text: 'contact 5 knows he can count on you', ref: { claim: 'c:x' } }]
        },
        {
          heading: 'Their list',
          lines: [{ text: '4 asks are on their list', ref: { line: '4 asks are on their list' } }]
        }
      ],
      left: ['What they told Uuli: 0 of 3 sent (no room)'],
      held: false
    },
    { 'contact 5': 'Sam' }
  );
  assert.ok(heard.shows === 'summary');
  assert.deepEqual(
    heard.parts.map((p) => [p.heading, p.rows.map((r) => r.text)]),
    [
      ['What Uuli believes', ['Sam knows he can count on you']],
      ['Your list', ['4 asks are on your list']]
    ]
  );
  // That's wrong still names the line as the AI hears it.
  assert.deepEqual(heard.parts[1].rows[0].wrong, { line: '4 asks are on their list' });
  assert.deepEqual(heard.left, [
    'What you told Uuli: none of its 3 lines fit this time, so your AI does not hear them.'
  ]);
  assert.equal(
    leftLine('What Uuli believes: 6 of 18 sent (no room)'),
    'What Uuli believes: 6 of 18 lines fit; your AI does not hear the rest.'
  );
  assert.equal(
    leftLine('Their calendar could not be read just now'),
    'Your calendar could not be read just now.'
  );
});

test('each contact label an AI hears maps back to its name, for the user’s own screen', async () => {
  const { memory } = await import('@uuli/memory');
  const { contactNames } = await import('../src/lib/server/gate/names.ts');
  await (await memory()).mergeSetting('person-labels', { "sam o'neill": 41 });
  assert.equal((await contactNames())['contact 41'], "Sam O'Neill");
});

test("That's wrong on the section takes the line out through the route, and the toast's Undo puts it back", async () => {
  const { memory } = await import('@uuli/memory');
  const { sayWrong, TAKEN_OUT } = await import('../src/lib/matters/ai-hears.ts');
  const { CORRECTION_NOT_SAVED } = await import('../src/lib/api.ts');
  const mem = await memory();
  await met();
  const LINE = 'Throws on the wheel at dawn';
  await believe('b:wheel', LINE);
  const { claimById } = await import('../src/lib/server/truth/bind.ts');
  const wheel = async () => (await claimById(claimFor('b:wheel')!))?.status;
  try {
    await withRoute(async () => {
      const row = (await shownRows()).find((r) => r.text === LINE);
      assert.ok(row?.wrong);
      let reads = 0;
      toasts.length = 0;
      assert.equal(await sayWrong(row.wrong, () => void (reads += 1)), true);
      assert.equal(await wheel(), 'superseded', "the user's word replaced it");
      assert.ok(!(await shownRows()).some((r) => r.text === LINE), 'gone from the section');
      assert.ok(!(await sentLines()).includes(LINE), 'gone from who_am_i');
      assert.equal(reads, 1, 'the page reads the summary again once it is saved');

      const [taken] = toasts;
      assert.equal(taken?.text, TAKEN_OUT);
      assert.ok(taken.undo);
      await taken.undo();
      assert.equal(await wheel(), 'standing', 'back as it stood');
      assert.ok(
        (await shownRows()).some((r) => r.text === LINE),
        'back on the section'
      );
      assert.ok((await sentLines()).includes(LINE), 'back in who_am_i');
      assert.equal(reads, 2, 'and again after the Undo');

      // Nothing is left to put back, so the Undo throws and the toast says it did not undo.
      await assert.rejects(async () => taken.undo?.());
      // A line the summary does not send is refused, said so, with no Undo offered.
      toasts.length = 0;
      assert.equal(await sayWrong({ line: 'A line Uuli never sent' }, () => {}), false);
      assert.deepEqual(toasts, [{ text: CORRECTION_NOT_SAVED, undo: undefined }]);
    });
  } finally {
    await mem.db.query(`delete from claims where handle = $1`, ['b:wheel']);
  }
});

test("an invite's title shows as someone else's words, with no That's wrong", async () => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  await met();
  const access = await mem.getSetting('access');
  await mem.setSetting('access', { aiReadsText: true, sources: { calendar: true }, folders: [] });
  // Two repeating events in the calendar ahead: one the user made, one they were invited to.
  const now = Date.now();
  const day = 86_400_000;
  const row = (series: string, title: string, invited: boolean, inDays: number) => {
    const at = new Date(now + inDays * day);
    return {
      id: `${series}@${at.toISOString()}`,
      series,
      title,
      at: at.toISOString(),
      end: new Date(at.getTime() + 3_600_000).toISOString(),
      allDay: false,
      day: null,
      calendar: 'Home',
      location: null,
      invited,
      cancelled: false,
      people: 0,
      readAt: new Date(now).toISOString(),
      node: null
    };
  };
  await mem.replaceCalendarAhead({
    from: new Date(now - 2 * day).toISOString(),
    to: new Date(now + 120 * day).toISOString(),
    readAt: new Date(now).toISOString(),
    rows: [
      row('hears-own', 'Pottery class', false, 1),
      row('hears-own', 'Pottery class', false, 8),
      row('hears-invite', 'Board prep', true, 2),
      row('hears-invite', 'Board prep', true, 9)
    ]
  });
  try {
    await withRoute(async () => {
      const rows = await shownRows();
      const own = rows.find((r) => r.text.includes('Pottery class'));
      assert.ok(own?.wrong, "the user's own event can be marked wrong");
      assert.equal(own.theirs, false);
      assert.deepEqual(
        rows.find((r) => r.text.includes('Board prep')),
        {
          text: 'Board prep',
          theirs: true,
          wrong: null
        }
      );
    });
  } finally {
    await mem.setSetting('access', access);
    await mem.db.query(`delete from calendar_ahead where series like 'hears-%'`);
  }
});

test("What you told Uuli shows a line That's wrong took out as one the user said isn't right", async () => {
  const { memory } = await import('@uuli/memory');
  const { EMBEDDING_DIMS, useEmbedder } = await import('@uuli/models');
  const { learnedList } = await import('../src/lib/server/learned.ts');
  const { TOLD, toldMark } = await import('../src/lib/cares/told-words.ts');
  const mem = await memory();
  await met();
  useEmbedder(async (texts) => texts.map(() => new Array(EMBEDDING_DIMS).fill(0.05)));
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 25, 12) });
  try {
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, minutes) values
       ('hears-told', $1, 'apps', 'Figma', 'focus', 'Figma', 75)`,
      [new Date(2026, 10, 18, 10).toISOString()]
    );
    // The words of a chat's That's wrong: the user's own, so true.
    const at = new Date(2026, 10, 24).toISOString();
    await seedBeliefs([
      {
        id: 'b:own-words',
        statement: 'I teach on Thursdays',
        about: [],
        kind: 'fact',
        confidence: 'high',
        status: 'confirmed',
        evidence: [],
        since: at,
        lastConfirmed: at,
        yourWords: 'I teach on Thursdays',
        receipts: [],
        by: 'you'
      }
    ]);
    const figma = (await sentLines()).find((l) => l.startsWith('Figma: '));
    assert.ok(figma, "last week's app time is sent");
    const undo = await sayWrong('Figma: ');
    assert.ok('change' in undo);

    const rows = await learnedList();
    const marked = rows.find((r) => r.words === figma);
    assert.ok(marked, 'the not-true line is listed');
    assert.equal(marked.by, 'you');
    assert.equal(toldMark(marked), 'saidWrong');
    assert.equal(TOLD.saidWrong, "You said this isn't right");
    const own = rows.find((r) => r.words === 'I teach on Thursdays');
    assert.ok(own);
    assert.equal(toldMark(own), null, 'their own words carry no mark');
    assert.equal(toldMark({ ...marked, held: true }), null, 'a held row offers Remove only');
    await post({ undo });
  } finally {
    mock.timers.reset();
    useEmbedder(null);
    await mem.db.query(`delete from claims where handle = $1`, ['b:own-words']);
    await mem.db.query(`delete from claims where source = 'you'`);
    await mem.db.query(`delete from moments where id like 'hears-%'`);
  }
});
