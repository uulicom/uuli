// The tools that replaced a chat's control lines (docs/decisions/2026-12-09_what-the-ai-does-it-does-with-a-tool.md):
// forget and set_bucket_use, and change_item on a care. Each acts only on what the AI
// declared in its fields, through the consent gate, with Undo; no code reads the answer's prose or
// the user's words for meaning. Every name and line here is made up.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { anyWording, forAll, freshSeed, noiseText, spanOf, type Rng } from './property/gen.ts';

useThrowawayHome('chat-control-tools', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { forgetsOf, takeForget } = await import('../src/lib/server/chat/forget.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { careDone, isCareId } = await import('../src/lib/server/live/care-done.ts');
const { foundIn, typedOf } = await import('../src/lib/server/live/consent.ts');
const { addCare, listCares } = await import('../src/lib/server/cares/store.ts');
const { unnote } = await import('../src/lib/server/noted.ts');
const { LIVE_TOOLS } = await import('../src/lib/server/ai/purposes.ts');

/** A turn whose tools read nothing of anyone else's. */
const turnOf = () => ({ lines: [] as { cite: string }[] });

describe('the tools are chat tools that keep what the AI declared', () => {
  test('forget and set_bucket_use are live tools that keep, never read or change', () => {
    for (const tool of ['forget', 'set_bucket_use'] as const)
      assert.equal(LIVE_TOOLS[tool].does, 'keep', tool);
  });
});

describe('any wording, the same outcome', () => {
  // Their message is any wording at all. A because copied from it acts; one they did not type
  // waits. Changing the words while keeping where they came from never changes the outcome.
  const NOT_TYPED = 'zqxv';
  const caseOf = (r: Rng) => {
    const typed = anyWording(r);
    // A because copied from their own words: never from inside a quote, which someone else wrote.
    const own = ownWords(typed)
      .sentences.flatMap((t) => t.split('…'))
      .map((t) => t.trim())
      .filter(Boolean);
    const span = own.length ? spanOf(r, r.pick(own)) : '';
    return { typed, because: r.next() < 0.5 ? span : `${span} ${NOT_TYPED} ${noiseText(r, 2)}` };
  };

  test('forget acts exactly when because is their own words this turn', async () => {
    await forAll(freshSeed(), 200, caseOf, ({ typed, because }) => {
      const turn = turnOf();
      takeForget(turn, typed, { lines: [2], because });
      const acted = forgetsOf(turn).length > 0;
      // Their own words, and enough of them (`foundIn`): one common word is not an ask.
      const typedIt = !because.includes(NOT_TYPED) && foundIn(typedOf(typed), because) !== null;
      return acted === typedIt || `acted ${acted} for "${because}" in "${typed}"`;
    });
  });

  test('a care is marked done exactly when because is their own words this turn', async () => {
    await forAll(freshSeed(), 12, caseOf, async ({ typed, because }) => {
      await emptyMemory();
      const { care } = await addCare('Water the fig tree on the balcony');
      assert.ok(care);
      const said = await careDone({ line: null, own: { text: typed } }, `care:${care.id}`, 'done', {
        because,
        turn: turnOf()
      });
      const done = !!(await listCares()).find((c) => c.id === care.id)?.last_done;
      const typedIt = !because.includes(NOT_TYPED) && foundIn(typedOf(typed), because) !== null;
      if (done !== typedIt) return `done ${done} for "${because}" in "${typed}"`;
      return done ? said.heading === 'Changed just now' : /Nothing changed/.test(said.notes[0]);
    });
  });
});

describe('change_item on a care', () => {
  beforeEach(emptyMemory);

  /** A chat with one line of the user's, for the care's card to go under. */
  async function lineOfTheirs(text: string) {
    const mem = await memory();
    await mem.db.query(`insert into chats (id, title) values ('c:fig', 'Fig')`);
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text) values ('c:fig:1', 'c:fig', 'you', $1)`,
      [text]
    );
    return 'c:fig:1';
  }
  const notedOf = async (line: string) =>
    (
      await (
        await memory()
      ).db.query<{ noted: { id: string; where?: string; text: string }[] | null }>(
        `select noted from chat_messages where id = $1`,
        [line]
      )
    ).rows[0].noted ?? [];

  test('a care id is told apart from a list item id by its prefix alone', () => {
    assert.equal(isCareId('care:abc'), true);
    assert.equal(isCareId('k:abc'), false);
  });

  test('done on their words puts a card under their line, and Undo puts the last done back', async () => {
    const { care } = await addCare('Call the allotment society about the shed');
    assert.ok(care);
    const typed = 'I called the allotment society this morning.';
    const line = await lineOfTheirs(typed);
    const NOW = new Date(2027, 2, 4, 10, 0);
    const said = await careDone(
      { line, own: { text: typed } },
      `care:${care.id}`,
      'done',
      { because: 'I called the allotment society', turn: turnOf() },
      NOW
    );
    assert.equal(said.heading, 'Changed just now');
    const after = (await listCares()).find((c) => c.id === care.id)!;
    assert.equal(new Date(after.last_done!).getTime(), NOW.getTime());
    const [card] = await notedOf(line);
    assert.equal(card.where, 'What matters to you');
    assert.equal(card.text, 'Done: Call the allotment society about the shed');

    assert.equal(await unnote('c:fig', line, card.id), true);
    assert.equal((await listCares()).find((c) => c.id === care.id)!.last_done, null);
  });

  test('any status but done, or an id that is no care, changes nothing', async () => {
    const { care } = await addCare('Oil the garden gate');
    assert.ok(care);
    const call = { because: 'oiled the gate', turn: turnOf() };
    const own = { line: null, own: { text: 'I oiled the gate' } };
    assert.match((await careDone(own, `care:${care.id}`, 'open', call)).notes[0], /only to status/);
    assert.match((await careDone(own, 'care:nothing', 'done', call)).notes[0], /Nothing they care/);
    assert.equal((await listCares()).find((c) => c.id === care.id)!.last_done, null);
  });
});
