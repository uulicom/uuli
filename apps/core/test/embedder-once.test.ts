// The multilingual model is the app's default (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md,
// part 4): with nothing saved, the server saves it once, and vectors stored with the English model
// are read again with it. A choice the user saved is kept. Every line here is made up.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('embedder-once', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { embedderName, setEmbedder, useEmbedder } = await import('@uuli/models');
const { APP_EMBEDDER, EMBEDDER_SETTING, embedderPresent, readAgainDone, useSavedEmbedder } =
  await import('../src/lib/server/embedder.ts');

const present = embedderPresent(APP_EMBEDDER) && !process.env.UULI_EMBEDDER;
// A fake model: every text is the same unit vector, so the read again runs with no weights.
const unit = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
useEmbedder(async (texts) => texts.map(() => unit));
after(() => {
  setEmbedder('bge-small-en');
  useEmbedder(null);
});

test('a choice the user saved is kept', { skip: !present }, async () => {
  const mem = await memory();
  await mem.setSetting(EMBEDDER_SETTING, 'bge-small-en');
  assert.equal(await useSavedEmbedder(), 'bge-small-en');
  assert.equal(await mem.getSetting(EMBEDDER_SETTING), 'bge-small-en');
});

test(
  'with nothing saved, the multilingual model is saved once and old vectors are read again',
  { skip: !present },
  async () => {
    const mem = await memory();
    setEmbedder('bge-small-en');
    await mem.db.query(`delete from settings where key = $1`, [EMBEDDER_SETTING]);
    await mem.db.query(
      `insert into guardrails (id, kind, phrase, builtin, enabled, embedding)
     values ('g-shed', 'never_say', 'the allotment shed', false, true, $1::vector)`,
      [JSON.stringify(unit)]
    );
    assert.equal(await useSavedEmbedder(), APP_EMBEDDER);
    assert.equal(embedderName(), APP_EMBEDDER);
    assert.equal(await mem.getSetting(EMBEDDER_SETTING), APP_EMBEDDER);
    await readAgainDone();
  }
);
