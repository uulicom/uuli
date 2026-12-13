// "Not quite" on a card keeps the user's words once: as their claim in the truth layer, bound to the
// card by id. The card, What you told Uuli and a chat all read that one record, so an edit or a
// Remove on any of them shows on the rest. A throwaway memory; every person here is invented.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('care-words');

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const store = await import('../src/lib/server/cares/store.ts');
const { editTold, learnedList, removeTold } = await import('../src/lib/server/learned.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');

const GUESS = 'You and Tamsin Oyelaran speak about once a fortnight';
const WORDS = 'Tamsin is my sister and we speak most evenings';

async function found(): Promise<void> {
  await (await memory()).mergeSetting('access', { aiReadsText: true });
  await store.syncInferred([
    {
      id: 'people:tamsin',
      area: 'people',
      statement: GUESS,
      question: 'Is Tamsin someone you keep up with?',
      who: 'Tamsin Oyelaran',
      evidence: [],
      score: 70
    }
  ]);
}

const card = async () => (await store.listCares()).find((c) => c.id === 'people:tamsin');
const toldRows = async () => (await learnedList()).filter((r) => r.by === 'you');
const times = (text: string, words: string) => text.split(words).length - 1;

test('one "Not quite" shows on the card, in What you told Uuli and once in a chat', async () => {
  await found();
  assert.equal((await store.sayItBetter('people:tamsin', WORDS)).ok, true);

  const c = await card();
  assert.equal(c?.status, 'adjusted');
  assert.equal(c?.your_words, WORDS);
  assert.deepEqual(
    (await toldRows()).map((r) => r.words),
    [WORDS],
    'listed with what they told Uuli'
  );
  const prompt = (await chatPrompt({ question: 'How often do I speak to Tamsin?' })).text;
  assert.equal(times(prompt, WORDS), 1, 'a chat hears it once');
  assert.equal(times(prompt, GUESS), 0, "Uuli's guess is not sent beside it");

  // Saying it better again replaces the words; it never adds a second line.
  const again = 'Tamsin is my sister; we speak every evening';
  assert.equal((await store.sayItBetter('people:tamsin', again)).ok, true);
  assert.equal((await card())?.your_words, again);
  assert.deepEqual(
    (await toldRows()).map((r) => r.words),
    [again]
  );
});

test('Edit and Remove under What you told Uuli reach the card', async () => {
  const [row] = await toldRows();
  const edited = 'Tamsin is my twin sister and we speak most evenings';
  assert.equal(await editTold(row.id, edited), 'edited');
  assert.equal((await card())?.your_words, edited, 'the card shows the edit');
  assert.deepEqual(
    (await toldRows()).map((r) => r.words),
    [edited]
  );

  const [now] = await toldRows();
  assert.equal(await removeTold([now.id]), 'removed');
  const c = await card();
  assert.equal(c?.your_words, null);
  assert.equal(c?.status, 'inferred', "with their words gone, it is Uuli's guess again");
  assert.equal((await toldRows()).length, 0);
});

test('a care found again under the same id starts without words said to the old one', async () => {
  await found();
  assert.equal((await store.sayItBetter('people:tamsin', WORDS)).ok, true);
  await (await memory()).db.query(`delete from cares`);
  await found();
  const c = await card();
  assert.equal(c?.your_words, null);
  assert.equal(c?.status, 'inferred');
  // The words stay theirs, listed with what they told Uuli, until they remove them.
  assert.ok((await toldRows()).some((r) => r.words === WORDS));
});

test('Undo of "Not quite" puts the guess back and takes the words away', async () => {
  const { db } = await memory();
  await db.query(`delete from cares`);
  await db.query(`delete from claims`);
  await found();
  assert.equal((await store.sayItBetter('people:tamsin', WORDS)).ok, true);
  // The card's Undo answers reopen.
  assert.equal(await store.answerCare('people:tamsin', 'reopen'), true);
  const c = await card();
  assert.equal(c?.status, 'inferred');
  assert.equal(c?.your_words, null);
  assert.equal((await toldRows()).length, 0);
});
