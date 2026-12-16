import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { useThrowawayHome, emptyMemory } from './home.ts';
useThrowawayHome('open-brain-reimport', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { importOpenBrain, importedCount, removeOpenBrain } =
  await import('#lib/server/import/open-brain.ts');
const { PATCH } = await import('../src/routes/api/import/open-brain/+server.ts');
const { notRight } = await import('#lib/server/truth/bind.ts');
const { editTold, removeTold } = await import('#lib/server/learned.ts');
const mem = await memory();
useEmbedder(async (ts) => ts.map(() => [1, ...Array(383).fill(0)]));
after(() => useEmbedder(null));
beforeEach(emptyMemory);
const row = {
  id: 'c2dd1fbc-b74a-4a75-8fa6-3e9fc11e5124',
  content: 'The demo orchard opens in April.',
  created_at: '2026-12-03T00:00:00Z'
};
const august = 'The demo orchard opens in August.';
const november = 'The demo orchard opens in November.';
const read = (content = row.content, project = 'one') =>
  importOpenBrain([{ ...row, content }], undefined, project);
const claims = () => mem.claims({ sources: ['you'], statuses: ['standing', 'contested'] });
const words = async () => (await claims()).map((c) => c.text).sort();
const hits = async () =>
  (
    await mem.db.query<{ text: string }>(
      "select text from passages where source='open-brain' order by text"
    )
  ).rows.map((r) => r.text);
async function choose(
  conflict: { key: string; incoming: string; at: string },
  choice: 'local' | 'remote'
) {
  const { key, incoming, at } = conflict;
  return (
    await PATCH({
      request: new Request('http://localhost/api/import/open-brain', {
        method: 'PATCH',
        body: JSON.stringify({ key, incoming, at, choice })
      })
    })
  ).status;
}
async function correct() {
  await read();
  const [c] = await claims();
  assert.equal((await notRight(c.id, { words: august })).refused, false);
}
test('an unchanged reimport skips and a remote edit replaces both memory and search', async () => {
  await read();
  assert.equal((await read()).already, 1);
  assert.equal((await read(november)).updated, 1);
  assert.deepEqual(await words(), [november]);
  assert.deepEqual(await hits(), [november]);
  assert.equal(await importedCount(), 1);
  assert.equal((await read(november)).already, 1);
  assert.equal(await removeOpenBrain(), 1);
  assert.deepEqual(await words(), []);
  assert.deepEqual(await hits(), []);
});
test('a local correction stays active when the remote is unchanged or agrees', async () => {
  await correct();
  assert.equal((await read()).kept, 1);
  assert.equal((await read(august)).already, 1);
  assert.deepEqual(await words(), [august]);
  assert.ok(!(await hits()).includes(row.content));
});
test('editing a told line keeps the link across replacing the local claim', async () => {
  await read();
  assert.equal(await editTold((await claims())[0].handle!, august), 'edited');
  assert.equal((await read()).kept, 1);
  assert.equal((await read(november)).conflicts[0].local, august);
  assert.deepEqual(await words(), [august]);
});
for (const choice of ['local', 'remote'] as const)
  test('a conflict defaults to Uuli until the user selects ' + choice, async () => {
    await correct();
    const {
      conflicts: [review]
    } = await read(november);
    assert.equal(review.local, august);
    assert.equal(review.incoming, november);
    assert.deepEqual(await words(), [august]);
    assert.equal(await choose({ ...review, incoming: 'Unreviewed words' }, choice), 409);
    assert.equal(await choose(review, choice), 200);
    assert.equal(await choose(review, choice), 409);
    assert.equal((await read(november)).conflicts.length, 0);
    assert.deepEqual(await words(), [choice === 'local' ? august : november]);
    if (choice === 'remote') assert.deepEqual(await hits(), [november]);
  });
test('a superseded review cannot overwrite a newer correction or deletion', async () => {
  await correct();
  const [review] = (await read(november)).conflicts;
  await notRight((await claims())[0].id, { words: 'A later local correction.' });
  assert.equal(await choose(review, 'remote'), 409);
  const [latest] = (await read(november)).conflicts;
  assert.equal(await removeTold([(await claims())[0].id]), 'removed');
  assert.equal(await choose(latest, 'remote'), 409);
  assert.equal((await read()).deleted, 1);
  assert.equal((await read(november)).deleted, 1);
  assert.deepEqual(await words(), []);
  assert.deepEqual(await hits(), []);
});
test('removing one thought prevents resurrection but another project can use the same ID', async () => {
  await read();
  await removeTold([(await claims())[0].handle!]);
  assert.deepEqual(await hits(), []);
  assert.equal((await read(november)).deleted, 1);
  assert.equal((await read(august, 'two')).imported, 1);
  assert.deepEqual(await words(), [august]);
});
test('identical imports can diverge independently, even with the same UUID', async () => {
  await read();
  assert.equal((await read(row.content, 'two')).already, 1);
  assert.equal((await read(november)).updated, 1);
  assert.deepEqual(await words(), [row.content, november].sort());
  assert.equal((await read(august, 'two')).updated, 1);
  assert.deepEqual(await words(), [august, november].sort());
  assert.deepEqual(await hits(), [august, november].sort());
});
test('a blocked edit leaves the accepted copy untouched', async () => {
  await read();
  const result = await read('sk-ant-' + 'api03-' + 'a'.repeat(62));
  assert.equal(result.held.credentials, 1);
  assert.deepEqual(await words(), [row.content]);
  assert.deepEqual(await hits(), [row.content]);
});

test('when both versions agree that becomes the baseline for the next import', async () => {
  await correct();
  assert.equal((await read(august)).already, 1);
  assert.equal((await read(november)).updated, 1);
  assert.deepEqual(await words(), [november]);
  assert.deepEqual(await hits(), [november]);
});

test('a local note predating the import is never silently replaced', async () => {
  const { keepTold } = await import('#lib/server/you-told.ts');
  await keepTold(row.content, 'told');
  assert.equal((await read()).already, 1);
  const [conflict] = (await read(november)).conflicts;
  assert.equal(conflict.local, row.content);
  assert.equal(await choose(conflict, 'remote'), 200);
  assert.deepEqual(await words(), [row.content, november].sort());
  await removeOpenBrain();
  assert.deepEqual(await words(), [row.content]);
});

test('two imported records that converge keep one active copy and can split again', async () => {
  await read();
  await read(august, 'two');
  assert.equal((await read(august)).updated, 1);
  assert.deepEqual(await words(), [august]);
  assert.deepEqual(await hits(), [august]);
  assert.equal((await read(november, 'two')).updated, 1);
  assert.deepEqual(await words(), [august, november].sort());
});

test('a fresh local edit during a remote update rolls back the stale write', async () => {
  await read();
  const [first] = await claims();
  useEmbedder(async (ts) => {
    await notRight(first.id, { words: august });
    return ts.map(() => [1, ...Array(383).fill(0)]);
  });
  try {
    await assert.rejects(read(november), /changed during import/);
  } finally {
    useEmbedder(async (ts) => ts.map(() => [1, ...Array(383).fill(0)]));
  }
  assert.deepEqual(await words(), [august]);
  assert.deepEqual(await hits(), []);
  assert.equal((await read(november)).conflicts.length, 1);
});

test('upgrading a legacy passage keeps its ID linked even when locally corrected', async () => {
  const { applyOnce } = await import('../../../packages/memory/src/once.ts');
  await read();
  await mem.db.query('delete from open_brain_rows');
  await mem.db.query("update passages set id=$1,item=$1 where source='open-brain'", [
    'ob:' + row.id
  ]);
  await notRight((await claims())[0].id, { words: august });
  await mem.db.exec("update settings set value=value-'open-brain-row-identities' where key='once'");
  await applyOnce(mem.db);
  await applyOnce(mem.db);
  assert.equal((await read()).kept, 1);
  assert.deepEqual(await words(), [august]);
  assert.deepEqual(await hits(), []);
  assert.equal((await read(november)).conflicts[0].local, august);
});
