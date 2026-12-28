import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Memory } from '../src/index.ts';
import { snapshot, rehearse } from '../src/archive.ts';

test('recover into an independent database without authority, generated indexes or vectors from the source', async (t) => {
  const m = await Memory.temporary();
  t.after(() => m.close());
  const key = randomBytes(32);
  await m.setSetting('mcp-token', 'secret@example.invalid');
  await m.setSetting('text-retention', { files: 30 });
  await m.db.exec(`
insert into chat_folders(id,name,parent_id) values ('child','Desk','parent'),('parent','Work',null);
insert into chats(id,title,folder_id,context) values ('c','Ceramics','child','machine-specific');
insert into chat_messages(id,chat_id,role,text) values('m','c','user','Handmade mug');
insert into chat_attachments values ('m',0,'photo','clay',decode('0080ff','hex'));
insert into keepers(id,kind,title) values ('k','remember','Glaze');
insert into task_entries(item_id,id,note) values ('k','note','Blue');
insert into events(id,at,seen,source,kind,body) select i::text,now(),now(),'files','item','{"large":9007199254740993}' from generate_series(1,260) i;
insert into passages(id,source,kind,item,text,embedding) values ('p','files','doc','file','Pottery',array_fill(1::real,array[384])::vector);
`);
  const blocks = await snapshot(m.db, key);
  assert.ok(!Buffer.concat(blocks).includes('Handmade mug'));
  await m.db.query('delete from chats');
  const restored = await rehearse(blocks, key);
  t.after(() => restored.close());
  assert.deepEqual(
    (
      await restored.db.query(
        'select title,parent_id,context from chats join chat_folders on folder_id=chat_folders.id'
      )
    ).rows,
    [{ title: 'Ceramics', parent_id: 'parent', context: null }]
  );
  assert.deepEqual(
    (
      await restored.db.query(
        "select text,encode(png,'hex') as hex from chat_messages join chat_attachments on message_id=id"
      )
    ).rows,
    [{ text: 'Handmade mug', hex: '0080ff' }]
  );
  assert.deepEqual((await restored.db.query('select note from task_entries')).rows, [
    { note: 'Blue' }
  ]);
  assert.deepEqual(
    (
      await restored.db.query(
        "select count(*)::int n from passages where embedding is null and tsv @@ plainto_tsquery('english','pottery')"
      )
    ).rows,
    [{ n: 1 }]
  );
  assert.deepEqual(
    (
      await restored.db.query(
        "select count(*)::int n from events where body->>'large'='9007199254740993'"
      )
    ).rows,
    [{ n: 260 }]
  );
  assert.equal(
    Number(
      (
        await restored.db.query(
          "insert into events(id,at,seen,source,kind) values ('next',now(),now(),'files','item') returning seq"
        )
      ).rows[0].seq
    ),
    261
  );
  assert.equal(await restored.getSetting('mcp-token'), null);
  assert.deepEqual(await restored.getSetting('text-retention'), { files: 30 });
  assert.equal((await m.db.query('select id from chats')).rows.length, 0);
});

test('wrong keys, tampering, reordering and incomplete snapshots fail closed', async (t) => {
  const m = await Memory.temporary();
  t.after(() => m.close());
  const key = randomBytes(32);
  const blocks = await snapshot(m.db, key);
  await assert.rejects(rehearse(blocks, randomBytes(32)));
  await assert.rejects(rehearse(blocks.slice(0, -1), key));
  await assert.rejects(rehearse([...blocks, blocks[1]], key));
  await assert.rejects(rehearse([blocks[0], blocks[2], blocks[1], ...blocks.slice(3)], key));
  blocks[1][0] ^= 1;
  await assert.rejects(rehearse(blocks, key));
});

test('schema additions require an explicit recovery review', async (t) => {
  const { archiveColumns } = await import('../src/archive.ts');
  const m = await Memory.temporary();
  t.after(() => m.close());
  const omitted = new Set(
    'approval_history egress mcp_connections notes phone_alerts ready renderings runs truth_changes turn_checkpoints unfinished workflow_events workflow_proposals workflow_runs workflow_tasks'.split(
      ' '
    )
  );
  const skipped: Record<string, string> = {
    agents: 'connections retirement',
    chats: 'context',
    chat_messages: 'sources noted trail held rules',
    keepers: 'ai_change',
    claims: 'embedding',
    guardrails: 'embedding',
    moments: 'embedding',
    nodes: 'embedding',
    passages: 'embedding tsv',
    writing: 'embedding'
  };
  const columns = archiveColumns();
  const { rows } = await m.db.query<{ table_name: string; column_name: string }>(
    `select table_name,column_name from information_schema.columns where table_schema='public'`
  );
  for (const { table_name: table, column_name: col } of rows) {
    if (omitted.has(table)) continue;
    assert.ok(
      columns[table]?.includes(col) || skipped[table]?.split(' ').includes(col),
      table + '.' + col
    );
  }
});

test('an encrypted local file restores after the source closes and never replaces an earlier copy', async (t) => {
  const { mkdtemp, rm, readFile, stat, truncate, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeLocalArchive, readLocalArchive } = await import('../src/archive.ts');
  const dir = await mkdtemp(join(tmpdir(), 'uuli-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'test.archive');
  const key = randomBytes(32);
  const m = await Memory.temporary();
  try {
    await m.db.query("insert into chats(id,title) values ('test','Secret garden plans')");
    const n = await writeLocalArchive(m.db, key, path);
    assert.equal((await stat(path)).size, n);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.ok(!(await readFile(path)).includes('Secret garden plans'));
    await assert.rejects(writeLocalArchive(m.db, randomBytes(32), path), { code: 'EEXIST' });
    assert.deepEqual(await readdir(dir), ['test.archive']);
  } finally {
    await m.close();
  }
  const recovered = await readLocalArchive(path, key);
  try {
    assert.deepEqual((await recovered.db.query('select title from chats')).rows, [
      { title: 'Secret garden plans' }
    ]);
  } finally {
    await recovered.close();
  }
  await truncate(path, 12);
  await assert.rejects(readLocalArchive(path, key));
});
