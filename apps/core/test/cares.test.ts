// What matters to the user: the rules that read it, the store that keeps the user's answers over
// Uuli's guesses, and recall's section. A throwaway memory; no home folder is read.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Care, CareStatus } from '../src/lib/server/cares/store.ts';
import { namesOff, useThrowawayHome } from './home.ts';

useThrowawayHome('cares');

const MIN = 60_000;
const DAY = 86_400_000;
const NOW = new Date(2026, 10, 25, 12, 0).getTime();

test('someone answered quickly and often is a care; family comes first', async () => {
  const { peopleCares } = await import('../src/lib/server/cares/infer.ts');
  const msgs = [];
  for (let i = 0; i < 10; i++) {
    const t = NOW - (i + 1) * DAY;
    msgs.push({ at: t, conversation: 'sam', fromMe: false, group: false, name: 'Sam Rivera' });
    msgs.push({ at: t + 3 * MIN, conversation: 'sam', fromMe: true, group: false });
  }
  // Slow replies are not a care.
  for (let i = 0; i < 10; i++) {
    const t = NOW - (i + 1) * DAY;
    msgs.push({ at: t, conversation: 'bank', fromMe: false, group: false, name: 'Ines' });
    msgs.push({ at: t + 5 * 60 * MIN, conversation: 'bank', fromMe: true, group: false });
  }
  // A group is never one person.
  for (let i = 0; i < 10; i++) {
    const t = NOW - (i + 1) * DAY;
    msgs.push({ at: t, conversation: 'g', fromMe: false, group: true, name: 'Climbing' });
    msgs.push({ at: t + MIN, conversation: 'g', fromMe: true, group: true });
  }
  const plain = peopleCares(msgs, NOW);
  const quick = plain.filter((c) => c.id.startsWith('people:quick'));
  assert.deepEqual(
    quick.map((c) => c.statement),
    ['You answer Sam Rivera within minutes']
  );
  assert.match(quick[0].evidence[0], /answered 10 of Sam Rivera's messages, usually within 3 min/);
  assert.ok(quick[0].score >= 50 && quick[0].score < 85, 'not sure yet: Uuli asks');
  const family = peopleCares(msgs, NOW, (n) => (n.startsWith('Sam') ? 'partner' : undefined));
  const sam = family.find((c) => c.id.startsWith('people:quick'))!;
  assert.equal(sam.statement, 'Sam Rivera comes first');
  assert.ok(sam.score >= 85, `a partner answered within minutes is sure: ${sam.score}`);
});

test('staying in touch over weeks asks whether it matters, with no nudge promised', async () => {
  const { peopleCares } = await import('../src/lib/server/cares/infer.ts');
  const msgs = [10, 20, 31, 42, 52].map((d) => ({
    at: NOW - d * DAY,
    conversation: 'nora',
    fromMe: d % 2 === 0,
    group: false,
    name: 'Nora'
  }));
  const touch = peopleCares(msgs, NOW).find((c) => c.id.startsWith('people:touch'))!;
  assert.equal(touch.statement, 'You stay in touch with Nora');
  assert.match(touch.question, /talk every/);
  const later = peopleCares(msgs, NOW + 30 * DAY).find((c) => c.id.startsWith('people:touch'))!;
  assert.match(later.question, /It's been 6 weeks since you and Nora talked/);
  // Uuli has no nudge for a quiet friendship, so the question offers none.
  for (const q of [touch.question, later.question]) {
    assert.doesNotMatch(q, /nudge/i);
    assert.match(q, /Does staying in touch with Nora matter to you\?$/);
  }
});

test("a talk at 9 pm yesterday is yesterday's talk on the user's clock", async () => {
  const { peopleCares } = await import('../src/lib/server/cares/infer.ts');
  const zone = process.env.TZ;
  // New York, where 9 PM is already the next day in Greenwich.
  process.env.TZ = 'America/New_York';
  try {
    const now = new Date(2026, 10, 25, 10, 0).getTime();
    const last = new Date(2026, 10, 24, 21, 0).getTime();
    const msgs = [30, 20, 10, 0].map((d) => ({
      at: last - d * DAY,
      conversation: 'nora',
      fromMe: false,
      group: false,
      name: 'Nora'
    }));
    const touch = peopleCares(msgs, now).find((c) => c.id.startsWith('people:touch'))!;
    assert.equal(touch.evidence[1], 'Last talked yesterday.');
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('quiet evenings and weekends from app time', async () => {
  const { timeCares } = await import('../src/lib/server/cares/infer.ts');
  const spans = [];
  const from = NOW - 28 * DAY;
  for (let d = 1; d <= 28; d++) {
    const day = new Date(NOW - d * DAY);
    day.setHours(9, 0, 0, 0);
    const wd = day.getDay();
    if (wd === 0 || wd === 6) {
      spans.push({ kind: 'music and video', start: day.getTime(), end: day.getTime() + 60 * MIN });
      continue;
    }
    spans.push({ kind: 'editor', start: day.getTime(), end: day.getTime() + 8 * 60 * MIN });
    // One evening in five has an hour of work after 5:30.
    if (d % 5 === 0) {
      const eve = new Date(day);
      eve.setHours(19, 0, 0, 0);
      spans.push({ kind: 'terminal', start: eve.getTime(), end: eve.getTime() + 60 * MIN });
    }
  }
  const cares = timeCares(spans, from, NOW);
  const evenings = cares.find((c) => c.id === 'time:evenings')!;
  assert.ok(evenings, 'evenings are free on most weekdays');
  assert.match(evenings.evidence[0], /No work apps after 5:30 on \d+ of the last 20 weekdays/);
  assert.ok(evenings.score >= 50 && evenings.score < 90);
  assert.ok(cares.some((c) => c.id === 'time:weekends'));
  // Too few days: nothing.
  assert.deepEqual(timeCares(spans.slice(0, 3), from, NOW), []);
});

test('the strongest work and outside-work topics, and where typed words belong', async () => {
  const { areaOf, topicCares } = await import('../src/lib/server/cares/infer.ts');
  const cares = topicCares([
    // Still called by its keywords: never asked about, however strong.
    { id: 't:0', label: 'kiln, glaze, harbor', bucket: 'work', weight: 30 },
    { id: 't:1', label: 'Halden launch', bucket: 'work', weight: 9 },
    { id: 't:2', label: 'Sourdough', bucket: 'making', weight: 5 },
    { id: 't:3', label: 'Tax forms', bucket: 'money', weight: 20 }
  ]);
  assert.deepEqual(
    cares.map((c) => [c.area, c.statement]),
    [
      ['work', 'Halden launch is a big part of your work right now'],
      ['joys', 'You make time for Sourdough']
    ]
  );
  assert.equal(areaOf('Never send money without asking me'), 'limits');
  assert.equal(areaOf('Weekends are for the kids'), 'time');
  assert.equal(areaOf('Photography on Sundays'), 'joys');
  assert.equal(areaOf('My mum comes first'), 'people');
  assert.equal(areaOf('I want more time for climbing'), 'joys');
});

test('the user’s answers win over Uuli’s guesses, and questions rest after skips', async () => {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const now = new Date(NOW);
  const care = (id: string, score: number) => ({
    id,
    area: 'work' as const,
    statement: `Statement ${id}`,
    question: `Question ${id}?`,
    evidence: ['seen'],
    score
  });
  await store.syncInferred([care('a', 70), care('b', 60), care('c', 90), care('d', 30)], now);
  assert.deepEqual(
    (await store.questions(now)).map((c) => c.id),
    ['a', 'b'],
    'asks at 50 to 84, surest first'
  );
  assert.deepEqual(
    (await store.listCares()).filter((c) => store.levelOf(c) === 'sure').map((c) => c.id),
    ['c'],
    'uses 85 and up'
  );

  // Yes confirms; a new reading keeps the user's side.
  await store.answerCare('a', 'yes', now);
  await store.syncInferred([care('a', 55), care('b', 60), care('c', 90)], now);
  const a = (await store.listCares()).find((c) => c.id === 'a')!;
  assert.equal(a.status, 'confirmed');
  assert.equal(store.levelOf(a), 'sure');
  assert.ok(!(await store.listCares()).some((c) => c.id === 'd'), 'a faded guess is gone');

  // Skip waits a day; the second skip waits a month.
  await store.answerCare('b', 'skip', now);
  assert.deepEqual(
    (await store.questions(now)).map((c) => c.id),
    []
  );
  assert.deepEqual(
    (await store.questions(new Date(NOW + 2 * DAY))).map((c) => c.id),
    ['b']
  );
  await store.answerCare('b', 'skip', new Date(NOW + 2 * DAY));
  assert.deepEqual(
    (await store.questions(new Date(NOW + 20 * DAY))).map((c) => c.id),
    []
  );
  assert.deepEqual(
    (await store.questions(new Date(NOW + 40 * DAY))).map((c) => c.id),
    ['b']
  );

  // No takes it out and keeps it out.
  await store.answerCare('b', 'no', now);
  await store.syncInferred([care('a', 55), care('b', 80), care('c', 90)], now);
  assert.ok(!(await store.listCares()).some((c) => c.id === 'b'));
  // Uuli suggests, never insists: a no is never asked again, even a year on.
  assert.ok(!(await store.questions(new Date(NOW + 400 * DAY))).some((c) => c.id === 'b'));

  // Their words stand for the care.
  const better = await store.sayItBetter('c', 'Evenings are family time, except Thursdays', now);
  assert.equal(better.ok, true);
  const c = (await store.listCares()).find((x) => x.id === 'c')!;
  assert.equal(store.sayCare(c), 'Evenings are family time, except Thursdays');

  // Something they add is theirs, and its area is read from the words.
  const added = await store.addCare('Never send money without asking me', now);
  assert.equal(added.care?.area, 'limits');
  assert.equal(added.care?.status, 'confirmed');
  await store.removeCare(added.care!.id);
  assert.ok(!(await store.listCares()).some((x) => x.id === added.care!.id));

  await (await memory()).db.query(`delete from cares`);
});

test('an evenings guess is asked once at any score from 50, and a skip never asks it again', async () => {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const now = new Date(NOW);
  const evenings = {
    id: 'time:evenings',
    area: 'time' as const,
    statement: 'Evenings after 5:30 are yours',
    question: 'Are evenings after 5:30 for you and your people, not work?',
    evidence: ['seen'],
    score: 90
  };
  await store.syncInferred([evenings], now);
  assert.deepEqual(
    (await store.questions(now)).map((c) => c.id),
    ['time:evenings']
  );
  const asked = (await store.listCares()).find((c) => c.id === 'time:evenings')!;
  assert.equal(store.levelOf(asked), 'asking', 'a guess about their time is never sure unasked');
  await store.answerCare('time:evenings', 'skip', now);
  for (const days of [2, 40, 400])
    assert.deepEqual(
      (await store.questions(new Date(NOW + days * DAY))).map((c) => c.id),
      [],
      `${days} days after the skip`
    );
  // A skip is not a yes.
  const skipped = (await store.listCares()).find((c) => c.id === 'time:evenings')!;
  assert.equal(skipped.status, 'inferred');
  await (await memory()).db.query(`delete from cares`);
});

test('a skipped care that fades keeps its skips and its rest', async () => {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const db = (await memory()).db;
  const guess = (id: string) => ({
    id,
    area: 'work' as const,
    statement: `Statement ${id}`,
    question: `Question ${id}?`,
    evidence: ['seen'],
    score: 60
  });
  await store.syncInferred([guess('skipped'), guess('plain')], new Date(NOW));
  await store.answerCare('skipped', 'skip', new Date(NOW));
  await store.answerCare('skipped', 'skip', new Date(NOW + 2 * DAY));
  // The next reading finds neither: their signal faded.
  await store.syncInferred([], new Date(NOW + 3 * DAY));
  const rows = (
    await db.query<{ id: string; skips: number; score: number; ask_after: Date | null }>(
      `select id, skips, score, ask_after from cares order by id`
    )
  ).rows;
  assert.deepEqual(
    rows.map((r) => ({ id: r.id, skips: r.skips, score: r.score, rests: r.ask_after !== null })),
    [{ id: 'skipped', skips: 2, score: 0, rests: true }],
    'the skipped guess stays at score 0; the one never skipped is gone'
  );
  assert.deepEqual(await store.listCares(), [], 'a faded guess is not shown');
  assert.deepEqual(await store.questions(new Date(NOW + 400 * DAY)), [], 'nor asked');
  // Found again, it comes back with its skips, so its rest still holds.
  await store.syncInferred([guess('skipped')], new Date(NOW + 4 * DAY));
  const back = (await store.listCares()).find((c) => c.id === 'skipped')!;
  assert.deepEqual([back.skips, back.score], [2, 60]);
  assert.deepEqual(await store.questions(new Date(NOW + 4 * DAY)), []);
  await db.query(`delete from cares`);
});

test('where a care came from has one wording for the screen and for how_i_work', async () => {
  const { careOrigin, originOf } = await import('../src/lib/cares/told-words.ts');
  const { careLine } = await import('../src/lib/server/picture/effects.ts');
  const at = new Date(NOW).toISOString();
  const care = (by: Care['by'], status: CareStatus, score = 60): Care => ({
    id: `${by}:${status}:${score}`,
    area: 'standards',
    statement: 'Doing things well matters to you.',
    question: null,
    who: null,
    evidence: [],
    score,
    status,
    answer: status === 'confirmed' ? 'yes' : null,
    your_words: status === 'adjusted' ? 'Doing it right matters to me' : null,
    skips: 0,
    ask_after: null,
    by,
    found: at,
    updated: at,
    answered: null,
    every_days: null,
    last_done: null,
    last_seen: null,
    rest_until: null
  });
  const rows = [
    care('you', 'confirmed', 100),
    care('questions', 'inferred', 88),
    care('questions', 'adjusted', 88),
    care('rules', 'confirmed'),
    care('rules', 'adjusted'),
    care('rules', 'inferred', 90)
  ];
  // The picture says where each line stands; its origin must read as the row on What matters does.
  const said = rows.map((c) => {
    const line = careLine(c)!;
    return { id: c.id, origin: originOf(line.source, line.standing) };
  });
  assert.deepEqual(
    said,
    rows.map((c) => ({ id: c.id, origin: careOrigin(c) }))
  );
  assert.deepEqual(
    said.map((s) => s.origin),
    ['You added this', 'From your answers', 'You said so', 'You said so', 'You said so', null]
  );
});

test('reading what matters again gives a kept preference its current words', async () => {
  const { memory } = await import('@uuli/memory');
  const { refreshCares } = await import('../src/lib/server/cares/index.ts');
  const { listCares } = await import('../src/lib/server/cares/store.ts');
  const db = (await memory()).db;
  const at = new Date(NOW).toISOString();
  await db.query(`insert into answers (item, value, at) values ('s-auto', 5, $1)`, [at]);
  // Kept with the words an older Uuli wrote, promising what it does not do.
  await db.query(
    `insert into cares (id, area, statement, evidence, score, by, found, updated)
     values ('you-said:style:autonomy', 'limits', 'Uuli handles small things without asking.',
       '[]'::jsonb, 92, 'questions', $1, $1)`,
    [at]
  );
  await refreshCares(new Date(NOW), true);
  const kept = (await listCares()).find((c) => c.id === 'you-said:style:autonomy');
  assert.equal(kept?.statement, "You'd like small things handled without asking.");
  await db.query(`delete from cares`);
  await db.query(`delete from answers`);
});

test('recall carries what matters, a person as their contact number where names may not go', async (t) => {
  await namesOff(t);
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const { recall } = await import('../src/lib/server/recall/index.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { HEADINGS, recallParts } = await import('../src/lib/server/recall/prompt.ts');
  /** What matters' lines in the parts recall gives, and every line of every part. */
  const linesOf = (parts: ReturnType<typeof recallParts>, heading?: string) =>
    parts.flatMap((p) =>
      typeof p === 'object' && 'lines' in p && (!heading || p.heading === heading)
        ? p.lines.map((l) => (typeof l === 'string' ? l : l.text))
        : []
    );
  await store.syncInferred(
    [
      {
        id: 'people:quick:x',
        area: 'people',
        statement: 'You answer Sam Rivera within minutes',
        question: 'q?',
        who: 'Sam Rivera',
        evidence: [],
        score: 92
      }
    ],
    new Date(NOW)
  );
  await store.addCare('Weekends are for family', new Date(NOW));
  const chat = recallParts(
    await recall(
      { purpose: 'chat', budget: 4000 },
      { gate: await openGate('chat'), withText: true }
    )
  );
  // A chat's care lines start with the care's id, for change_item; no other reader gets it.
  const chatCares = linesOf(chat, HEADINGS.cares).map((l) => l.replace(/^\(id care:[^)]+\) /, ''));
  assert.ok(linesOf(chat, HEADINGS.cares).every((l) => l.startsWith('(id care:')));
  assert.ok(chatCares.includes('Weekends are for family'), chatCares.join('\n'));
  assert.ok(
    chatCares.includes("You answer Sam Rivera within minutes (Uuli's guess)"),
    chatCares.join('\n')
  );
  const mcp = recallParts(
    await recall(
      { purpose: 'mcp:who_am_i', budget: 6000 },
      { gate: await openGate('mcp:who_am_i'), withText: false }
    )
  );
  assert.ok(!linesOf(mcp).some((l) => l.includes('Sam Rivera')), 'no name where names may not go');
  assert.ok(
    linesOf(mcp, HEADINGS.cares).some((l) => /You answer contact \d+ within minutes/.test(l))
  );
  await (await memory()).db.query(`delete from cares`);
});

// A picture's care line names its person through `nameOut`.

test('a person with a role on the People page leaves a picture care line as the role, never the first name', async () => {
  const { nameOut } = await import('../src/lib/server/picture/effects.ts');
  const { sayCare } = await import('../src/lib/server/cares/level.ts');
  const care = {
    statement: 'You answer Sam Rivera within minutes',
    your_words: 'I answer Sam the same day',
    answer: null,
    who: 'Sam Rivera'
  };
  const rows = [
    {
      row: 'a role, names kept back',
      speak: (name: string) => (name === 'Sam Rivera' ? 'your partner' : undefined),
      expected: 'I answer your partner the same day'
    },
    {
      row: 'names let through',
      speak: (name: string) => name,
      expected: 'I answer Sam the same day'
    },
    { row: 'a chat inside Uuli', speak: null, expected: 'I answer Sam the same day' },
    {
      row: 'names kept back, no role',
      speak: () => undefined,
      expected: 'I answer someone close to them the same day'
    }
  ];
  assert.deepEqual(
    rows.map((r) => ({ row: r.row, out: nameOut(sayCare(care), care.who, r.speak) })),
    rows.map((r) => ({ row: r.row, out: r.expected }))
  );
});

test('a surname that is also a role word never counts as names let through on a picture care line', async () => {
  const { nameOut } = await import('../src/lib/server/picture/effects.ts');
  const emma = { text: 'You pick up Emma after school', who: 'Emma Child' };
  const ann = { text: 'You call Ann every week', who: 'Ann Friend' };
  const role = (word: string) => (name: string) =>
    name === emma.who || name === ann.who ? `your ${word}` : undefined;
  const rows = [
    {
      row: 'Emma Child as your child',
      care: emma,
      speak: role('child'),
      out: 'You pick up your child after school'
    },
    {
      row: 'Ann Friend as your friend',
      care: ann,
      speak: role('friend'),
      out: 'You call your friend every week'
    },
    {
      row: 'the name itself, names let through',
      care: emma,
      speak: (name: string) => name,
      out: 'You pick up Emma after school'
    },
    { row: 'a chat inside Uuli', care: emma, speak: null, out: 'You pick up Emma after school' },
    {
      row: 'names kept back, no role',
      care: emma,
      speak: () => undefined,
      out: 'You pick up someone close to them after school'
    }
  ];
  assert.deepEqual(
    rows.map((r) => ({ row: r.row, out: nameOut(r.care.text, r.care.who, r.speak) })),
    rows.map((r) => ({ row: r.row, out: r.out }))
  );
});
