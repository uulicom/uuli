import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';
import { applyOnce } from '../src/once.ts';

for (const scenario of ['duplicate', 'edited twice', 'already canonical']) {
  test('Open Brain upgrade: ' + scenario, async (t) => {
    const m = await Memory.temporary();
    t.after(() => m.close());
    await m.db.exec(`
      update settings set value = value - 'open-brain-row-identities' where key = 'once';
      insert into claims (id, subject, text, words, source, origin, force, bound, said_at)
        select id, 'garden', words, words, 'you', 'open-brain', 'states', 'sure', now()
        from (values ('c1','seed'), ('c2','bud'), ('c3','bloom')) v(id,words);
      insert into passages (id, item, source, kind, text, title)
        values ('ob:a','ob:a','open-brain','thought','seed','legacy');
    `);
    if (scenario === 'edited twice') {
      await m.db.exec(`
        update claims set status='superseded' where id in ('c1','c2');
        insert into claim_links values ('c2','c1','supersedes'), ('c3','c2','supersedes');
      `);
    } else {
      const id = scenario === 'duplicate' ? 'ob:b' : 'ob:c1';
      await m.db.query(
        `insert into passages (id,item,source,kind,text,title)
        values ($1,$1,'open-brain','thought','seed','existing')`,
        [id]
      );
    }
    await applyOnce(m.db);
    assert.ok((await m.getSetting<string[]>('once'))?.includes('open-brain-row-identities'));
    const id = scenario === 'edited twice' ? 'ob:c3' : 'ob:c1';
    assert.deepEqual((await m.db.query('select id,item,title from passages')).rows, [
      { id, item: id, title: scenario === 'already canonical' ? 'existing' : 'legacy' }
    ]);
    assert.equal(
      (await m.db.query('select * from open_brain_rows')).rows.length,
      scenario === 'edited twice' ? 1 : 2
    );
  });
}
