import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';
import { vec } from '../src/schema.ts';

// Unit vectors that point along one axis, so similarity is easy to reason about.
const axis = (i: number): number[] => Array.from({ length: 384 }, (_, k) => (k === i ? 1 : 0));

test('stores nodes, searches by meaning, and never returns hidden ones', async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([
    {
      id: 'a',
      type: 'item',
      label: 'Premiere Pro',
      bucket: 'creative',
      weight: 44,
      embedding: axis(0)
    },
    {
      id: 'b',
      type: 'item',
      label: 'Stardew Valley',
      bucket: 'play',
      weight: 9,
      embedding: axis(1)
    },
    {
      id: 'c',
      type: 'item',
      label: 'Bank',
      bucket: 'web',
      weight: 99,
      hidden: true,
      embedding: axis(0)
    }
  ]);
  const hits = await m.search(axis(0), { limit: 5 });
  assert.equal(hits[0].id, 'a');
  assert.ok(hits.every((h) => h.id !== 'c'));
  assert.ok(hits[0].score > 0.99);
  await m.close();
});

test('an upsert without an embedding keeps the stored one', async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([{ id: 'a', type: 'item', label: 'A', embedding: axis(3) }]);
  await m.upsertNodes([{ id: 'a', type: 'item', label: 'A renamed', weight: 5 }]);
  const [hit] = await m.search(axis(3), { limit: 1 });
  assert.equal(hit.label, 'A renamed');
  await m.close();
});

test('walks the graph from an entity to every item that mentions it', async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([
    { id: 'e:tidewick', type: 'entity', label: 'tidewick' },
    { id: 'repo', type: 'item', label: 'tidewick repo', source: 'git' },
    { id: 'dl', type: 'item', label: 'Tidewick.dmg', source: 'files' },
    { id: 'secret', type: 'item', label: 'hidden thing', hidden: true },
    { id: 'b:projects', type: 'bucket', label: 'Projects' }
  ]);
  await m.upsertEdges([
    { from: 'repo', to: 'e:tidewick', kind: 'mentions', weight: 1 },
    { from: 'dl', to: 'e:tidewick', kind: 'mentions', weight: 1 },
    { from: 'secret', to: 'e:tidewick', kind: 'mentions', weight: 1 },
    { from: 'repo', to: 'b:projects', kind: 'in-bucket', weight: 1 }
  ]);
  const g = await m.neighbourhood('e:tidewick', 2);
  const ids = g.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ['b:projects', 'dl', 'e:tidewick', 'repo']);
  assert.ok(g.edges.every((e) => e.from !== 'secret' && e.to !== 'secret'));
  await m.close();
});

test("the map's count is every drawable thing, by bucket, over the whole memory", async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([
    { id: 'b:projects', type: 'bucket', label: 'Projects', bucket: 'projects' },
    { id: 'b:creative', type: 'bucket', label: 'Creative', bucket: 'creative' },
    { id: 'b:play', type: 'bucket', label: 'Play', bucket: 'play' },
    { id: 'repo', type: 'item', label: 'tidewick repo', bucket: 'projects', weight: 9 },
    { id: 'notes', type: 'item', label: 'Launch notes', bucket: 'projects', weight: 3 },
    { id: 't:launch', type: 'topic', label: 'Launch', bucket: 'projects' },
    { id: 'o:evenings', type: 'observation', label: 'Edits in the evening', bucket: 'creative' },
    {
      id: 'e:p-sam',
      type: 'entity',
      label: 'Sam Rivera',
      bucket: 'projects',
      facts: { kind: 'person' }
    },
    {
      id: 'secret',
      type: 'item',
      label: 'Held item',
      bucket: 'projects',
      weight: 99,
      hidden: true
    },
    { id: 'loose', type: 'item', label: 'Loose file', weight: 1 }
  ]);
  const map = await m.graph(1);
  assert.deepEqual(
    map.nodes.filter((n) => n.type === 'item').map((n) => n.id),
    ['repo']
  );
  assert.equal(map.kept, 4);
  assert.deepEqual(map.perBucket, { projects: 3, creative: 1 });
  await m.close();
});

test('resetGathered forgets what was found and keeps what the user chose', async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([
    { id: 'x', type: 'item', label: 'X' },
    { id: 'e:x', type: 'entity', label: 'x' }
  ]);
  await m.upsertEdges([{ from: 'x', to: 'e:x', kind: 'mentions', weight: 1 }]);
  await m.setSetting('access', { apps: true });
  await m.setSetting('mcp-token', 't');
  await m.setSetting('embedder', 'multilingual-e5-small');
  await m.setSetting('bucket-overrides', { warp: 'tools' });
  await m.saveGuardrail({
    id: 'u1',
    kind: 'never_say',
    phrase: 'my kids',
    builtin: false,
    enabled: true
  });
  assert.equal(await m.resetGathered(), 2);
  assert.equal((await m.counts()).items, 0);
  assert.equal((await m.counts()).edges, 0);
  assert.deepEqual(await m.getSetting('access'), { apps: true });
  assert.equal(await m.getSetting('mcp-token'), 't');
  assert.equal(await m.getSetting('embedder'), 'multilingual-e5-small');
  assert.equal(await m.getSetting('bucket-overrides'), null);
  assert.equal((await m.guardrails()).length, 1);
  await m.close();
});

test('fingerprints, settings and reveals round-trip', async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([{ id: 'x', type: 'item', label: 'X', fingerprint: 'f1' }]);
  assert.equal((await m.fingerprints()).get('x'), 'f1');
  await m.setSetting('access', { apps: true });
  assert.deepEqual(await m.getSetting('access'), { apps: true });
  assert.equal(await m.latestReveal(), null);
  await m.close();
});

test('a merged setting changes only the fields given, and starts the setting when there is none', async () => {
  const m = await Memory.temporary();
  await m.mergeSetting('choice', { study: true });
  assert.deepEqual(await m.getSetting('choice'), { study: true });
  await m.mergeSetting('choice', { notes: ['one'] });
  await m.mergeSetting('choice', { study: false });
  assert.deepEqual(await m.getSetting('choice'), { study: false, notes: ['one'] });
  await m.close();
});

test('a merged remove takes the item with that id out of each list given, and two at once both go', async () => {
  const m = await Memory.temporary();
  const item = (id: string) => ({ id, text: `item ${id}` });
  await m.mergeSetting('choice', {
    study: true,
    notes: [item('a'), item('b'), item('c')],
    feedback: [item('d')]
  });
  await Promise.all([
    m.mergeSetting('choice', {}, { fields: ['notes', 'feedback'], removeId: 'a' }),
    m.mergeSetting('choice', {}, { fields: ['notes', 'feedback'], removeId: 'd' })
  ]);
  assert.deepEqual(await m.getSetting('choice'), {
    study: true,
    notes: [item('b'), item('c')],
    feedback: []
  });
  await m.close();
});

test('a merged set writes keys of an object field, null removes one, and the rest stay', async () => {
  const m = await Memory.temporary();
  await m.mergeSetting('choice', {}, { field: 'edits', set: { overall: 'Warm' } });
  await Promise.all([
    m.mergeSetting('choice', {}, { field: 'edits', set: { texting: 'Short' } }),
    m.mergeSetting('choice', { study: true }, { field: 'edits', set: { spoken: 'Slow' } })
  ]);
  await m.mergeSetting('choice', {}, { field: 'edits', set: { overall: null } });
  assert.deepEqual(await m.getSetting('choice'), {
    study: true,
    edits: { texting: 'Short', spoken: 'Slow' }
  });
  await m.close();
});

test('a kept time moves only later, each field on its own, and a cleared field takes the next', async () => {
  const m = await Memory.temporary();
  const at = (h: number) => new Date(Date.UTC(2026, 10, 21, h)).toISOString();
  await m.keepLaterTime('read', 'git', at(9));
  await Promise.all([
    m.keepLaterTime('read', 'git', at(8)),
    m.keepLaterTime('read', 'apps', at(7))
  ]);
  assert.deepEqual(await m.getSetting('read'), { git: at(9), apps: at(7) });
  await Promise.all([
    m.keepLaterTime('read', 'git', at(10)),
    m.keepLaterTime('read', 'git', at(11))
  ]);
  assert.deepEqual(await m.getSetting('read'), { git: at(11), apps: at(7) });
  await m.mergeSetting('read', { git: null });
  await m.keepLaterTime('read', 'git', at(6));
  assert.deepEqual(await m.getSetting('read'), { git: at(6), apps: at(7) });
  await m.close();
});

test('a merged append adds to the end of a list, keeps only the last ones, and two at once both stay', async () => {
  const m = await Memory.temporary();
  const add = (n: number) =>
    m.mergeSetting('choice', {}, { field: 'notes', append: [`note ${n}`], keep: 3 });
  await m.mergeSetting('choice', { study: true }, { field: 'notes', append: ['note 1'], keep: 3 });
  assert.deepEqual(await m.getSetting('choice'), { study: true, notes: ['note 1'] });
  await Promise.all([add(2), add(3)]);
  assert.deepEqual(await m.getSetting('choice'), {
    study: true,
    notes: ['note 1', 'note 2', 'note 3']
  });
  await add(4);
  assert.deepEqual(await m.getSetting('choice'), {
    study: true,
    notes: ['note 2', 'note 3', 'note 4']
  });
  await m.close();
});

test('keeps the user own writing, searches it by register and meaning, prunes and resets it', async () => {
  const m = await Memory.temporary();
  const piece = (id: string, register: string, at: string, v: number | null, words = 9) => ({
    id,
    source: id.startsWith('msg') ? 'messages' : 'documents',
    register,
    text: `piece ${id}`,
    origin: 'test',
    words,
    at,
    embedding: v === null ? null : axis(v)
  });
  await m.upsertWriting([
    piece('msg:1', 'texting', '2026-11-01T10:00:00Z', 0),
    piece('msg:2', 'texting', '2026-11-02T10:00:00Z', 1),
    piece('msg:3', 'texting', '2026-11-03T10:00:00Z', null, 2),
    piece('doc:abc:0', 'long-form', '2026-10-01T10:00:00Z', 0),
    piece('doc:abc:1', 'long-form', '2026-10-01T10:00:00Z', 2)
  ]);
  const near = await m.searchWriting(axis(0), { limit: 5 });
  assert.deepEqual(
    near
      .slice(0, 2)
      .map((h) => h.id)
      .sort(),
    ['doc:abc:0', 'msg:1']
  );
  const texting = await m.searchWriting(axis(0), { register: 'texting', limit: 5 });
  assert.equal(texting[0].id, 'msg:1');
  assert.ok(texting.every((h) => h.register === 'texting'));
  // Pieces without a vector are kept for style but never found by meaning.
  assert.ok(!near.some((h) => h.id === 'msg:3'));
  const counts = await m.writingCounts();
  assert.equal(counts.find((c) => c.register === 'texting')?.n, 3);
  assert.equal((await m.writingPieces({ register: 'texting' }))[0].id, 'msg:3');

  await m.deleteWriting([], 'doc:abc:');
  assert.equal((await m.writingPieces({ register: 'long-form' })).length, 0);
  assert.equal(await m.pruneWriting('messages', 1), 2);
  assert.deepEqual([...(await m.writingIds())], ['msg:3']);

  await m.setSetting('writing-choice', { study: true });
  await m.setSetting('writing-state', { guide: 'x' });
  await m.resetGathered();
  assert.equal((await m.writingIds()).size, 0);
  assert.deepEqual(await m.getSetting('writing-choice'), { study: true });
  assert.equal(await m.getSetting('writing-state'), null);
  await m.close();
});

test("a list from before whose-words was stored counts only a rules-titled promise the user sent as typed, and a sorted promise as the AI's, once", async () => {
  const { SCHEMA } = await import('../src/schema.ts');
  const { applyOnce } = await import('../src/once.ts');
  const m = await Memory.temporary();
  // The database as an older version left it: no column, and the step not yet run.
  await m.db.exec(`alter table keepers drop column title_by`);
  await m.db.query(
    `update settings set value = value - 'title-by-backfill' - 'title-by-sorted-promise' where key = 'once'`
  );
  await m.db.exec(`
    insert into keepers (id, kind, title, reply, sorter, committed) values
      ('rules-promise', 'promise', 'I will bring the chairs', 'I will bring the chairs', 'rules', true),
      ('sorted-promise', 'promise', 'Send Tobi the gate code', 'I will sort it tonight', 'ai', true),
      ('changed-promise', 'promise', 'Bring the chairs Sunday', 'I will bring the chairs', 'you', true),
      ('no-reply-promise', 'promise', 'Feed the cat for Ola', null, 'rules', false),
      ('remember', 'remember', 'Water the fig tree', null, 'you', true),
      ('plan', 'plan', 'Dinner at the boathouse', null, 'rules', false),
      ('ask', 'ask', 'Can you send the deck?', 'yes will do', 'rules', true);
  `);

  // Opening it again runs the schema, then the once steps, as `prepare` does.
  await m.db.exec(SCHEMA);
  await applyOnce(m.db);
  const by = async () =>
    Object.fromEntries(
      (
        await m.db.query<{ id: string; title_by: string }>(
          `select id, title_by from keepers order by id`
        )
      ).rows.map((r) => [r.id, r.title_by])
    );
  assert.deepEqual(await by(), {
    ask: 'them',
    'changed-promise': 'them',
    'no-reply-promise': 'them',
    plan: 'them',
    remember: 'them',
    'rules-promise': 'you',
    // The AI wrote a sorted promise's title, so it is the AI's, and it can show as slipping.
    'sorted-promise': 'ai'
  });

  // It runs once: a later open leaves a title a Change marked the AI's as it is.
  await m.db.query(`update keepers set title_by = 'ai' where id = 'rules-promise'`);
  await m.db.exec(SCHEMA);
  await applyOnce(m.db);
  assert.equal((await by())['rules-promise'], 'ai');
});

test('an all-day item from before keeps its day as a date whichever way it was saved, then the flag goes, once', async () => {
  const { SCHEMA } = await import('../src/schema.ts');
  const { applyOnce } = await import('../src/once.ts');
  const m = await Memory.temporary();
  const reopen = async () => {
    await m.db.exec(SCHEMA);
    await applyOnce(m.db);
  };
  const before = (due: string) => ({
    kind: 'due',
    at: '2026-11-26T10:00:00Z',
    due: null,
    before: { status: 'open', due, due_day: null, all_day: true, ask_again: false }
  });
  const rows = async () =>
    (
      await m.db.query<{ id: string; due: string | null; due_day: string | null }>(
        `select id, to_char(due, 'YYYY-MM-DD HH24:MI') as due, due_day from keepers order by id`
      )
    ).rows;
  const hasFlag = async () =>
    (
      await m.db.query(
        `select 1 from information_schema.columns where table_name = 'keepers' and column_name = 'all_day'`
      )
    ).rows.length > 0;
  // One zone west of Greenwich, the furthest east and the furthest west: the session's zone is
  // the Mac's, as `prepare` sets it, and the rules saved their times in it.
  for (const zone of ['America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    await m.db.query(`select set_config('TimeZone', $1, false)`, [zone]);
    // The database as an older version left it: the flag still there, neither step yet run.
    await m.db.exec(`
      alter table keepers add column if not exists all_day boolean not null default false;
      update settings set value = value - 'all-day-keeps-its-day' - 'all-day-dropped' where key = 'once';
      delete from keepers;
    `);
    await m.db.query(
      `insert into keepers (id, kind, title, sorter, due, all_day, ai_change) values
         ('rules-midnight', 'plan', 'Dinner at the boathouse', 'rules', '2026-11-27 00:00', true, null),
         ('rules-tonight', 'promise', 'Call Ola back', 'rules', '2026-11-27 19:00', true, null),
         ('ai-greenwich', 'ask', 'Send the deck', 'ai', '2026-11-27 00:00Z', true, $1),
         ('timed', 'plan', 'Dentist', 'rules', '2026-11-27 15:30', false, null)`,
      [JSON.stringify(before('2026-11-27T00:00:00Z'))]
    );
    await reopen();
    const kept = [
      { id: 'ai-greenwich', due: null, due_day: '2026-11-27' },
      { id: 'rules-midnight', due: null, due_day: '2026-11-27' },
      { id: 'rules-tonight', due: null, due_day: '2026-11-27' },
      { id: 'timed', due: '2026-11-27 15:30', due_day: null }
    ];
    assert.deepEqual(await rows(), kept, zone);
    const change = (
      await m.db.query<{ b: Record<string, unknown> }>(
        `select ai_change->'before' as b from keepers where id = 'ai-greenwich'`
      )
    ).rows[0].b;
    // Undo puts back the day; the flag is gone from the "before" as from the table.
    assert.deepEqual(
      change,
      { status: 'open', due: null, due_day: '2026-11-27', ask_again: false },
      zone
    );
    assert.equal(await hasFlag(), false, zone);

    // Each runs once: a second open changes nothing.
    await reopen();
    assert.deepEqual(await rows(), kept, zone);
    assert.equal(await hasFlag(), false, zone);
  }
  await m.close();
});

test('a list item says whose words its title is only as you, them or ai', async () => {
  const m = await Memory.temporary();
  for (const by of ['you', 'them', 'ai'])
    await m.db.query(
      `insert into keepers (id, kind, title, title_by) values ($1, 'plan', 'Lunch', $1)`,
      [by]
    );
  await assert.rejects(
    m.db.query(
      `insert into keepers (id, kind, title, title_by) values ('x', 'plan', 'Lunch', 'x')`
    ),
    /keepers_title_by/
  );
  await m.close();
});

test('a database from before the title check sets an old title_by outside you, them or ai to them, logs the count, then adds the check', async (t) => {
  const { SCHEMA } = await import('../src/schema.ts');
  const { applyOnce } = await import('../src/once.ts');
  const m = await Memory.temporary();
  await m.db.exec(`
    alter table keepers drop constraint keepers_title_by;
    update settings set value = value - 'title-by-checked' where key = 'once';
    insert into keepers (id, kind, title, title_by) values
      ('odd', 'ask', 'Send the deck', 'x'),
      ('typed', 'promise', 'Bring the chairs', 'you');
  `);
  const log = t.mock.method(console, 'warn', () => {});
  await m.db.exec(SCHEMA);
  await applyOnce(m.db);
  const by = await m.db.query<{ id: string; title_by: string }>(
    `select id, title_by from keepers order by id`
  );
  assert.deepEqual(by.rows, [
    { id: 'odd', title_by: 'them' },
    { id: 'typed', title_by: 'you' }
  ]);
  assert.deepEqual(
    log.mock.calls.map((c) => c.arguments[0]),
    ['uuli: title-by-checked: set 1 list items whose title_by was none of you, them or ai to them']
  );
  await assert.rejects(
    m.db.query(`update keepers set title_by = 'x' where id = 'typed'`),
    /keepers_title_by/
  );

  // A database whose record of the step was lost runs it again, opens, and logs nothing.
  log.mock.resetCalls();
  await m.db.query(`update settings set value = value - 'title-by-checked' where key = 'once'`);
  await m.db.exec(SCHEMA);
  await applyOnce(m.db);
  assert.equal(log.mock.callCount(), 0);
  await m.close();
});

test('a database saved by the version before the flag went and the title check opens with both steps applied', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'uuli-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'warn', () => {});
  // The shape that version left on disk: the flag, no title check, and neither step run.
  const old = await Memory.open(dir);
  await old.db.exec(`
    alter table keepers add column all_day boolean not null default false;
    alter table keepers drop constraint keepers_title_by;
    update settings set value = value - 'all-day-dropped' - 'title-by-checked' where key = 'once';
    insert into keepers (id, kind, title, due, due_day, all_day, title_by) values
      ('lunch', 'plan', 'Lunch', null, '2026-11-28', true, 'rules');
  `);
  await old.close();

  const m = await Memory.open(dir);
  const row = await m.db.query(`select * from keepers where id = 'lunch'`);
  assert.equal(row.rows.length, 1);
  assert.equal((row.rows[0] as { due_day: string }).due_day, '2026-11-28');
  assert.equal((row.rows[0] as { title_by: string }).title_by, 'them');
  assert.equal('all_day' in (row.rows[0] as object), false);
  await m.close();
});

test('a list item is due at a time or on a day, never both, and the day reads back as written', async () => {
  const m = await Memory.temporary();
  await m.db.query(
    `insert into keepers (id, kind, title, due_day) values ('k1', 'plan', 'Dinner at the boathouse', '2026-11-27')`
  );
  const row = await m.db.query<{ due_day: unknown }>(`select due_day from keepers where id = 'k1'`);
  assert.equal(row.rows[0].due_day, '2026-11-27');

  await assert.rejects(
    m.db.query(
      `insert into keepers (id, kind, title, due, due_day)
       values ('k2', 'plan', 'Both', '2026-11-27T18:00:00Z', '2026-11-27')`
    ),
    /keepers_due_or_day/
  );
  await assert.rejects(
    m.db.query(
      `insert into keepers (id, kind, title, due_day) values ('k3', 'plan', 'No such day', '2026-02-30')`
    ),
    /out of range/
  );
});

test('memory reads days on this computer’s clock, and a date comes back as the day, not a time', async () => {
  const zone = process.env.TZ;
  // Fourteen hours ahead of Greenwich: a Greenwich noon is already the next day here.
  process.env.TZ = 'Pacific/Kiritimati';
  try {
    const m = await Memory.temporary();
    const shown = await m.db.query<{ TimeZone: string }>(`show TimeZone`);
    assert.equal(shown.rows[0].TimeZone, 'Pacific/Kiritimati');
    const day = await m.db.query<{ noon: unknown; written: unknown }>(
      `select (timestamptz '2026-11-27T12:00:00Z')::date as noon, date '2026-11-27' as written`
    );
    assert.deepEqual(day.rows[0], { noon: '2026-11-28', written: '2026-11-27' });
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('a guardrail keeps the words the user added to it, none by default', async () => {
  const m = await Memory.temporary();
  await m.db.exec(`
    insert into guardrails (id, kind, phrase) values ('g1', 'never_say', 'my clinic');
    insert into guardrails (id, kind, phrase, also) values ('g2', 'never_say', 'health', '{therapist}');
  `);
  const r = await m.db.query<{ id: string; also: string[] }>(
    `select id, also from guardrails order by id`
  );
  assert.deepEqual(r.rows, [
    { id: 'g1', also: [] },
    { id: 'g2', also: ['therapist'] }
  ]);
});

test('a chat line can be kept as a failed answer with what the guard held back', async () => {
  const m = await Memory.temporary();
  await m.db.exec(`
    insert into chats (id, title) values ('c1', 'Kiln');
    insert into chat_messages (id, chat_id, role, text) values ('a1', 'c1', 'uuli', 'Firing is Friday.');
    insert into chat_messages (id, chat_id, role, text, failed, held)
      values ('a2', 'c1', 'uuli', '', true, '[{"category":"health","count":2}]');
  `);
  const r = await m.db.query<{ id: string; failed: boolean; held: unknown }>(
    `select id, failed, held from chat_messages order by id`
  );
  assert.deepEqual(r.rows, [
    { id: 'a1', failed: false, held: null },
    { id: 'a2', failed: true, held: [{ category: 'health', count: 2 }] }
  ]);
});

test('the scan snapshot finds each item’s latest event through an index on the item id', async () => {
  const m = await Memory.temporary();
  const r = await m.db.query<{ indexdef: string }>(
    `select indexdef from pg_indexes where tablename = 'events' and indexname = 'events_item'`
  );
  assert.equal(r.rows.length, 1);
  assert.match(r.rows[0].indexdef, /itemId/);
});

test('a moment can carry a meaning vector, searched through its own index', async () => {
  const m = await Memory.temporary();
  await m.db.query(
    `insert into moments (id, at, source, kind, title, embedding)
     values ('m1', now(), 'messages', 'message', 'Sam', $1::vector), ('m2', now(), 'focus', 'app', 'Xcode', $2::vector)`,
    [vec(axis(0)), vec(axis(1))]
  );
  const near = await m.db.query<{ id: string }>(
    `select id from moments order by embedding <=> $1::vector limit 1`,
    [vec(axis(1))]
  );
  assert.equal(near.rows[0].id, 'm2');
  const index = await m.db.query<{ indexdef: string }>(
    `select indexdef from pg_indexes where tablename = 'moments' and indexname = 'moments_embedding'`
  );
  assert.match(index.rows[0]?.indexdef ?? '', /hnsw \(embedding vector_cosine_ops\)/);
});

test('a moment is embedded once, and a find search gives the nearest moments up to a time, with their vectors', async () => {
  const { searchMoments, setMomentEmbeddings, unembeddedMoments } = await import('../src/index.ts');
  const m = await Memory.temporary();
  await m.db.query(
    `insert into moments (id, at, source, kind, title, detail) values
       ('early', '2026-11-26T09:00:00Z', 'browser', 'visit', 'Kiln schedule', 'kiln.example'),
       ('mid', '2026-11-26T10:00:00Z', 'files', 'file', 'glaze.md', '~/Pottery/glaze.md'),
       ('late', '2026-11-27T09:00:00Z', 'browser', 'visit', 'Kiln repair', 'kiln.example')`
  );
  assert.deepEqual(
    (await unembeddedMoments(m.db)).map((x) => x.id),
    ['early', 'mid', 'late']
  );
  // The later visit is the nearer one, so only the time keeps it out of the first search.
  const nearly = axis(0).map((x, k) => (k === 2 ? 0.3 : x));
  await setMomentEmbeddings(m.db, [
    { id: 'early', embedding: nearly },
    { id: 'mid', embedding: axis(1) },
    { id: 'late', embedding: axis(0) }
  ]);
  assert.deepEqual(await unembeddedMoments(m.db), []);

  const before = new Date('2026-11-26T23:00:00Z');
  const found = await searchMoments(m.db, axis(0), { limit: 1, before });
  assert.deepEqual(
    found.map((x) => [x.id, x.kind, x.title, x.from_me, Math.round(x.score)]),
    [['early', 'visit', 'Kiln schedule', false, 1]]
  );
  assert.deepEqual(found[0].embedding, nearly);
  const later = await searchMoments(m.db, axis(0), { limit: 8, before: new Date('2026-11-28') });
  assert.deepEqual(
    later.map((x) => x.id),
    ['late', 'early', 'mid']
  );
});

test('a database from before the due day, the added words, failed answers and moment vectors gains them on its next open and keeps its rows', async () => {
  const { SCHEMA } = await import('../src/schema.ts');
  const m = await Memory.temporary();
  // The database as the version before these statements left it.
  await m.db.exec(`
    alter table keepers drop constraint keepers_due_or_day;
    alter table keepers drop column due_day;
    alter table guardrails drop column also;
    alter table chat_messages drop column failed;
    alter table chat_messages drop column held;
    drop index events_item;
    drop index moments_embedding;
    alter table moments drop column embedding;
    insert into keepers (id, kind, title, due) values ('k1', 'promise', 'Send the deck', '2026-11-27T17:00:00Z');
    insert into guardrails (id, kind, phrase) values ('g1', 'never_say', 'my clinic');
    insert into chats (id, title) values ('c1', 'Kiln');
    insert into chat_messages (id, chat_id, role, text) values ('a1', 'c1', 'uuli', 'Firing is Friday.');
    insert into moments (id, at, source, kind, title) values ('m1', now(), 'messages', 'message', 'Sam');
  `);

  // Opening it again runs the schema, as `prepare` does; a second open changes nothing.
  await m.db.exec(SCHEMA);
  await m.db.exec(SCHEMA);
  const kept = await m.db.query<{
    due_day: unknown;
    also: string[];
    failed: boolean;
    held: unknown;
    embedding: unknown;
  }>(
    `select k.due_day, g.also, c.failed, c.held, mo.embedding
     from keepers k, guardrails g, chat_messages c, moments mo`
  );
  assert.deepEqual(kept.rows, [
    { due_day: null, also: [], failed: false, held: null, embedding: null }
  ]);
  const constraints = await m.db.query(
    `select 1 from pg_constraint where conname = 'keepers_due_or_day'`
  );
  assert.equal(constraints.rows.length, 1);
  const indexes = await m.db.query<{ indexname: string }>(
    `select indexname from pg_indexes where indexname in ('events_item', 'moments_embedding') order by 1`
  );
  assert.deepEqual(
    indexes.rows.map((r) => r.indexname),
    ['events_item', 'moments_embedding']
  );
  await assert.rejects(
    m.db.query(`update keepers set due_day = '2026-11-27' where id = 'k1'`),
    /keepers_due_or_day/
  );
});

test(
  "Uuli's data folder is open to this login alone, an older open one included",
  {
    skip: process.platform === 'win32'
  },
  async () => {
    const { chmodSync, mkdtempSync, statSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { privateHome } = await import('../src/index.ts');
    const root = mkdtempSync(join(tmpdir(), 'uuli-private-'));
    const fresh = join(root, 'fresh');
    privateHome(fresh);
    assert.equal(statSync(fresh).mode & 0o777, 0o700);
    const older = join(root, 'older');
    privateHome(older);
    chmodSync(older, 0o755);
    privateHome(older);
    assert.equal(statSync(older).mode & 0o777, 0o700);
  }
);
