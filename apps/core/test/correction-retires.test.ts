// A correction retires the guess it contradicts (eval 12, 8 Dec 2026;
// docs/decisions/2026-12-08_a-correction-retires-the-guess-it-contradicts.md). A told line keeps
// the words they typed; "Forget that" in a chat forgets the lines the forget tool names, with Undo; a note a later word replaced shows as replaced; a guess the user said is not
// right is not listed as something they told Uuli; Memory lists a correction once. Every person, place and line here is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('correction-retires', { scan: true, tmp: true });
process.env.SHELL = '/usr/bin/true';

const { memory } = await import('@uuli/memory');
const { keepTold } = await import('#lib/server/you-told.ts');
const { keepNotes, withStillRight, NOTED_RULE } = await import('#lib/server/noted.ts');
type NoteShown = import('#lib/server/noted.ts').NoteShown;
/** A chat line's notes, as the page reads them. */
const shown = (...noted: NoteShown[]) => [{ noted }];
const { forgetNamed, forgetsOf, forgotLine, takeForget } =
  await import('#lib/server/chat/forget.ts');
const { formFindings } = await import('#lib/server/truth/findings.ts');
const { stillRight, undoChange, chatFix } = await import('#lib/server/truth/bind.ts');
const { standing } = await import('#lib/server/truth/now.ts');
const { learnedList } = await import('#lib/server/learned.ts');
const { toldUuli } = await import('#lib/memory/known.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

/** Mon 7 Dec 2026, mid-morning, on this Mac's clock. */
const MON = new Date(2026, 11, 7, 10, 30);

/** One of Uuli's guesses, kept as the reveal keeps it; its claim. */
async function guess(text: string) {
  const [handle] = await formFindings(
    'uuli.reveal',
    [{ text, about: [], confidence: 'low', receipts: [{ source: 'browser', detail: 'pages' }] }],
    MON
  );
  const [c] = await (await memory()).claims({ handles: [handle!] });
  return c;
}

describe('Forget in a chat', () => {
  test('the forget tool keeps the lines on its turn, only on their own words this turn', () => {
    assert.doesNotMatch(NOTED_RULE, /Forget:/, 'no control line: the tool says when');
    const turn = { lines: [] };
    const typed = 'Forget the bowls stuff, that was years ago.';
    // Words they did not type change nothing.
    assert.match(
      takeForget(turn, typed, { lines: [4], because: 'forget everything' }),
      /^Nothing was forgotten/
    );
    assert.deepEqual(forgetsOf(turn), []);
    // No line named: nothing to forget, and Uuli says so.
    assert.match(
      takeForget(turn, typed, { lines: [], because: 'Forget the bowls stuff' }),
      /name the numbered lines/
    );
    takeForget(turn, typed, { lines: [4, 7], because: 'Forget the bowls stuff' });
    takeForget(turn, typed, { lines: [7, 2], because: 'Forget the bowls stuff' });
    assert.deepEqual(forgetsOf(turn), [{ text: 'Forget', forget: [4, 7, 2] }]);
    assert.deepEqual(forgetsOf({}), [], 'another turn forgets nothing');
  });

  test("a guess of Uuli's and a line they told are forgotten by id, each with Undo", async () => {
    const bowls = await guess('You used to be at the bowls club every Saturday.');
    const told = await keepTold('I was club captain at bowls.', 'note', {}, MON);
    assert.ok(!('held' in told));
    const [mine] = await standing({ handles: [told.handle] });
    const gone = await forgetNamed([`claim:${bowls.id}`, `told:${mine.id}`, 'item:nothing'], MON);
    assert.deepEqual(
      gone.map((g) => g.text),
      ['You used to be at the bowls club every Saturday.', 'I was club captain at bowls.']
    );
    assert.deepEqual(await standing({ ids: [bowls.id, mine.id] }), []);
    assert.match(forgotLine(gone), /^Forgotten, with Undo under your line: "You used to be/);
    assert.match(forgotLine([]), /^Nothing was forgotten/);
    for (const g of gone) assert.ok(await undoChange(g.change));
    assert.equal((await standing({ ids: [bowls.id, mine.id] })).length, 2, 'Undo brings both back');
  });

  test('keepNotes forgets a Forget note, says so, and keeps a Forgot line with Undo', async () => {
    const bowls = await guess('You used to be at the bowls club every Saturday.');
    const said: string[] = [];
    const kept = await keepNotes(
      'no-such-line',
      [{ text: 'Forget', forget: [`claim:${bowls.id}`] }],
      MON,
      said
    );
    assert.equal(kept.length, 1);
    assert.equal(kept[0].forgot, true);
    assert.ok(kept[0].truth);
    assert.equal(said.length, 1);
    assert.match(said[0], /bowls club/);
    assert.deepEqual(await standing({ ids: [bowls.id] }), []);
  });
});

describe('a wrong fact is not shown as still noted', () => {
  test('a note whose told line a later word replaced is marked replaced', async () => {
    const first = await keepTold('Ibou is with me this weekend.', 'note', {}, MON);
    assert.ok(!('held' in first));
    const [was] = await standing({ handles: [first.handle] });
    await chatFix('Ibou is with me next weekend, not this one.', [
      { target: { kind: 'claim', claim: was }, tag: { lines: [], kind: 'claim' } }
    ]);
    const rows = await withStillRight(
      shown({ id: first.handle, text: 'Ibou is with me this weekend.', fresh: true, cares: [] })
    );
    assert.equal(rows[0].noted![0].replaced, true);
    const other = await keepTold('I keep bees.', 'note', {}, MON);
    assert.ok(!('held' in other));
    const kept = await withStillRight(
      shown({ id: other.handle, text: 'I keep bees.', fresh: true, cares: [] })
    );
    assert.equal(kept[0].noted![0].replaced, undefined);
  });
});

describe('a guess stays a guess', () => {
  test('a guess said not right is listed as corrected, linked to the guess, never as something they said', async () => {
    const guessed = "You've gone from running a course to solving a problem.";
    const running = await guess(guessed);
    await stillRight(running.id as ClaimId, false);
    const told = await keepTold('I stopped parkrun in the spring.', 'told', {}, MON);
    assert.ok(!('held' in told));
    const rows = await learnedList();
    const said = rows.find((r) => r.words === 'I stopped parkrun in the spring.');
    assert.equal(said?.status, 'confirmed');
    assert.equal(said?.replaced, undefined);
    const fixed = rows.find((r) => r.status === 'corrected');
    assert.deepEqual(fixed?.replaced, [{ claim: running.id, text: guessed }]);
    assert.equal(rows.length, 2);
    assert.ok(
      rows.every((r) => r.claim.startsWith('c:')),
      'each row names its claim'
    );
  });

  test('Memory lists a correction once: a corrected node whose words are a told row is left out', () => {
    const graph = {
      nodes: [
        {
          id: 'o:1',
          type: 'observation' as const,
          label: 'Jess is your partner.',
          weight: 1,
          hidden: false,
          corrected: true as const,
          toldBy: ['c:jess']
        },
        {
          id: 'o:2',
          type: 'observation' as const,
          label: 'Dev is your mate.',
          weight: 1,
          hidden: false,
          corrected: true as const,
          toldBy: ['c:dev']
        }
      ],
      edges: [],
      kept: 2,
      perBucket: {}
    };
    assert.deepEqual(
      toldUuli(graph, new Set(['c:jess'])).map((t) => t.name),
      ['Dev is your mate.']
    );
    assert.equal(toldUuli(graph).length, 2);
  });
});

describe('a correction meets the guess it contradicts', () => {
  test("a told line that fixes Uuli's guess by id replaces it, and Undo brings it back", async () => {
    const shoes = await guess(
      'You used to keep up with the Tuesday five-a-side league. Are running shoes taking its place?'
    );
    const done = await chatFix('I stopped five-a-side because I hurt my ankle, not running.', [
      { target: { kind: 'claim', claim: shoes }, tag: { lines: [], kind: 'claim' } }
    ]);
    assert.deepEqual(await standing({ ids: [shoes.id] }), []);
    assert.ok(done.change && (await undoChange(done.change)));
    assert.equal((await standing({ ids: [shoes.id] })).length, 1);
  });
});
