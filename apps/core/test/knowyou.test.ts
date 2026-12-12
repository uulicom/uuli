// Getting to know you: the order questions come in, the run's cap, skips, the user's rules
// keeping a question out, and the plain preferences the answers form. No score is ever shown.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('knowyou');

const NOW = new Date(2026, 10, 25, 14, 0);
const DAY = 86_400_000;

test('every question is in the order once, and no emotional-stability item is asked', async () => {
  const { ITEMS, ORDER } = await import('../src/lib/server/knowyou/items.ts');
  assert.equal(new Set(ORDER).size, ORDER.length);
  assert.deepEqual([...ORDER].sort(), ITEMS.map((i) => i.id).sort());
  for (const i of ITEMS)
    assert.doesNotMatch(i.text, /blue|mood|anxious|upset|worry|stress/i, i.text);
});

test('the answers form plain preferences, and the middle says nothing', async () => {
  const { preferences, traitScores } = await import('../src/lib/server/knowyou/index.ts');
  const at = NOW.toISOString();
  const a = (item: string, value: number | null) => ({ item, value, at });
  // Organised: "I like order" yes, "I often forget to put things back" no: clearly organised.
  const list = [
    a('c3', 5),
    a('c2', 1),
    a('e1', 3),
    a('e4', 3),
    a('s-auto', 5),
    a('v-bene', 5),
    a('v-powr', 4),
    a('o1', null)
  ];
  assert.deepEqual(traitScores(list).organised, { score: 100, n: 2 });
  assert.deepEqual(traitScores(list).outgoing, { score: 50, n: 2 });
  const prefs = preferences(list);
  assert.deepEqual(
    prefs.map((p) => p.statement),
    [
      'You like things in order.',
      "You'd like small things handled without asking.",
      'Your people come first.'
    ]
  );
  // One answer is not enough for a trait.
  assert.deepEqual(preferences([a('c3', 5)]), []);
  // A style answered "no" says the other way.
  assert.equal(
    preferences([a('s-short', 1)])[0].statement,
    'You like replies with some warmth. Uuli writes replies with a little more warmth and detail.'
  );
});

test('no preference line promises what Uuli does not do', async () => {
  const { preferences, STYLE_LINES, TRAIT_LINES, VALUE_LINES } =
    await import('../src/lib/server/knowyou/index.ts');
  const { ITEMS } = await import('../src/lib/server/knowyou/items.ts');
  const lines = [
    ...Object.values(TRAIT_LINES).flatMap((l) => [l.high, l.low]),
    ...Object.values(VALUE_LINES).map((l) => l.line),
    ...Object.values(STYLE_LINES).flatMap((l) => [l.yes, l.no])
  ];
  assert.equal(lines.length, 28, 'every trait end, value and style answer');
  // A half about what Uuli does says where it is true: in the drafts the AI writes, or always.
  for (const l of lines)
    if (l.uuli) assert.ok(['drafts', 'always'].includes(l.uuli.true), l.uuli.text);
  // Each Uuli half has a row that fails without the code that keeps it, so a new one fails here
  // until it has one: the drafts lines reach a drafted reply (ready.test.ts), a no to a question
  // is never asked again (cares.test.ts, and the skip row below), and the slipping nudge comes a
  // day early (order.test.ts) and reaches Home (one-order.test.ts).
  assert.deepEqual(
    lines.flatMap((l) => (l.uuli ? [`${l.uuli.true}: ${l.uuli.text}`] : [])),
    [
      'drafts: Uuli drafts replies with warmth.',
      'drafts: Uuli keeps replies to the point.',
      'always: Uuli suggests, never insists.',
      'always: Uuli warns you early when something slips.',
      'drafts: Uuli keeps that in mind in drafts.',
      'drafts: Uuli keeps replies short and to the point.',
      'drafts: Uuli writes replies with a little more warmth and detail.'
    ]
  );
  // Wanting to be asked first: Uuli clears untouched catch-up asks and past plans on its own, so
  // the line promises no asking.
  assert.equal(
    preferences([{ item: 's-auto', value: 1, at: NOW.toISOString() }])[0].statement,
    'You want to be asked first, however small the thing.'
  );
  // Clearly not outgoing: Uuli has no code that gathers messages, so the line promises none.
  const at = NOW.toISOString();
  const quiet = ITEMS.filter((i) => i.kind === 'trait' && i.about === 'outgoing').map((i) => ({
    item: i.id,
    value: i.key === 1 ? 1 : 5,
    at
  }));
  const outgoing = preferences(quiet).find((p) => p.id === 'you-said:trait:outgoing');
  assert.equal(outgoing?.statement, 'You like quiet time.');
});

test('questions come in order, the run stops at 20, a skip waits a month, answers become cares', async () => {
  const { memory } = await import('@uuli/memory');
  const ky = await import('../src/lib/server/knowyou/index.ts');
  const { listCares } = await import('../src/lib/server/cares/store.ts');
  const first = await ky.nextQuestion(NOW, { during: 'run' });
  assert.equal(first.question?.id, 'c3');
  assert.deepEqual(first.question?.ends, ['Not like me', 'Very like me']);

  assert.deepEqual(await ky.answer('c3', 5, NOW), { ok: true });
  assert.equal((await ky.nextQuestion(NOW)).question?.id, 's-auto');
  assert.deepEqual(await ky.answer('s-auto', 5, NOW), {
    ok: true,
    formed: "You'd like small things handled without asking."
  });
  // The second organised answer forms its line.
  await ky.answer('c1', 4, NOW);
  const cares = await listCares();
  assert.ok(cares.some((c) => c.id === 'you-said:trait:organised' && c.by === 'questions'));

  // Skips: not asked again for 30 days.
  await ky.answer('e1', null, NOW);
  assert.notEqual((await ky.nextQuestion(NOW)).question?.id, 'e1');
  assert.equal((await ky.nextQuestion(new Date(NOW.getTime() + 31 * DAY))).question?.id, 'e1');
  assert.deepEqual(await ky.answer('nope', 3, NOW), { ok: false });
  assert.deepEqual(await ky.answer('a1', 9, NOW), { ok: false });

  // The run asks at most 20.
  const { ORDER } = await import('../src/lib/server/knowyou/items.ts');
  for (const id of ORDER.slice(0, 20)) await ky.answer(id, 3, NOW);
  assert.equal((await ky.nextQuestion(NOW, { during: 'run' })).question, null);
  assert.ok((await ky.nextQuestion(NOW)).question, 'after the reveal, the rest are asked');

  // Start over: every answer and preference goes.
  await ky.forgetAnswers();
  assert.equal((await ky.nextQuestion(NOW)).question?.id, 'c3');
  assert.ok(!(await listCares()).some((c) => c.by === 'questions'));
  await (await memory()).db.query(`delete from answers`);
});
