// Uuli's own Postgres: it answers as PGlite does, keeps transactions whole, comes
// back after a crash, never outlives the process that started it, and joins a server already
// running on its folder. Skipped, with the reason, on a system with no Postgres build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite, types } from '@electric-sql/pglite';
import { openNative, postgresPresent, socketDirFor } from '../src/index.ts';

const skip = postgresPresent()
  ? false
  : 'no Postgres build for this system (npm run build-postgres -w @uuli/postgres)';
const homes: string[] = [];
const freshHome = () => {
  const h = mkdtempSync(join(tmpdir(), 'uuli-pg-'));
  homes.push(h);
  return h;
};
after(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});

/** Values as both engines give them, in a form assert can compare. */
const shape = (v: unknown): unknown =>
  v instanceof Date
    ? `Date(${v.toISOString()})`
    : v instanceof Uint8Array
      ? `bytes(${[...v].join(',')})`
      : typeof v === 'bigint'
        ? `bigint(${v})`
        : Array.isArray(v)
          ? v.map(shape)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]))
            : v;

const PARITY = [
  `select 1::int8 as i8, 9007199254740993::int8 as big, 1.5::numeric as n, 2::int2 as s, 3::int4 as i, 3.5::float8 as f, 1.25::float4 as f4`,
  `select '2026-01-02'::date as d, array['2026-01-02', null]::date[] as ds, '2026-01-02 03:04:05'::timestamp as ts, '2026-01-02 03:04:05.678+00'::timestamptz as tz, interval '1 day 2 hours' as iv`,
  `select array['a','b',null] as arr, array[1,2]::int8[] as i8s, array[[1,2],[3,4]]::int4[] as nested, array['{"x":1}']::jsonb[] as js, array['x y', 'q"z']::text[] as quoted`,
  `select '{"a":[1,{"b":null}]}'::jsonb as j, '[1,2]'::json as j2, true as b, false as nb, null::text as nothing, 'x'::bytea as by, ''::text as empty`,
  `select to_tsvector('english', 'Café naïve Über straße Running') as v, lower('ÉCOLE Über') as l, 'é' ~ '[[:alpha:]]' as alpha`,
  // Curly quotes and emoji split words as in PGlite ("build" is found in “build”).
  `select to_tsvector('english', 'He said “build agents” now 😔 and CAFÉ’s straße—ok …end') as v, '“' ~ '[[:alpha:]]' as q, 'Éa' ilike 'éA' as il`,
  `select now()::date = current_date as today, current_setting('TimeZone') as tz, current_setting('DateStyle') as ds`,
  `select x from (values ('b'), ('a'), ('B'), ('é'), ('e')) v(x) order by x`
];

test('it answers every kind of value exactly as PGlite does', { skip }, async () => {
  const native = await openNative({ home: freshHome(), log: () => {} });
  // PGlite as memory opens it: a date read back as the day written.
  const lite = await PGlite.create({ parsers: { [types.DATE]: (v: string) => v } });
  try {
    for (const sql of PARITY) {
      const [a, b] = [await native.query(sql), await lite.query(sql)];
      assert.deepEqual(shape(a.rows), shape(b.rows), sql);
      assert.deepEqual(
        a.fields.map((f) => f.name),
        b.fields.map((f) => f.name)
      );
    }
    // Parameters, Dates included, go in as PGlite sends them.
    const when = new Date('2026-01-02T03:04:05.678Z');
    const p = `select $1::timestamptz as tz, $2::timestamp as ts, $3::jsonb as j, $4::text[] as a, $5::bool as b, $6::int8 as n`;
    const params = [when, when, { x: [1, 'y'] }, ['a', 'b'], true, 42];
    assert.deepEqual(
      shape((await native.query(p, params)).rows),
      shape((await lite.query(p, params)).rows)
    );
    // Rows touched, and several statements at once.
    await native.exec('create table t (a int); create table u (b int)');
    await lite.exec('create table t (a int); create table u (b int)');
    const [ni, li] = [
      await native.query('insert into t values (1), (2), (3)'),
      await lite.query('insert into t values (1), (2), (3)')
    ];
    assert.equal(ni.affectedRows, li.affectedRows);
    assert.equal((await native.query('select * from t')).affectedRows, 0);
    const ex = await native.exec('select 1 as a; select 2 as b');
    assert.deepEqual(
      ex.map((r) => r.rows),
      [[{ a: 1 }], [{ b: 2 }]]
    );
  } finally {
    await native.close();
    await lite.close();
  }
});

test(
  'a transaction commits whole or not at all, and others wait their turn',
  { skip },
  async () => {
    const db = await openNative({ home: freshHome(), log: () => {} });
    try {
      await db.exec('create table k (n int primary key)');
      await db.transaction(async (tx) => {
        await tx.query('insert into k values (1)');
        await tx.query('insert into k values (2)');
      });
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.query('insert into k values (3)');
          await tx.query('insert into k values (1)'); // duplicate: the whole transaction goes
        })
      );
      assert.deepEqual(
        (await db.query<{ n: number }>('select n from k order by n')).rows.map((r) => r.n),
        [1, 2]
      );
      // Two transactions asked at once run one after the other, never interleaved.
      const order: string[] = [];
      await Promise.all(
        ['a', 'b'].map((who) =>
          db.transaction(async (tx) => {
            order.push(`${who} start`);
            await tx.query('select pg_sleep(0.05)');
            order.push(`${who} end`);
          })
        )
      );
      assert.deepEqual(order, ['a start', 'a end', 'b start', 'b end']);
    } finally {
      await db.close();
    }
  }
);

test('after the server is killed, the next query starts it again', { skip }, async () => {
  const home = freshHome();
  const db = await openNative({ home, log: () => {} });
  try {
    await db.exec('create table r (n int); insert into r values (7)');
    const pid = Number(readFileSync(join(home, 'data', 'postmaster.pid'), 'utf8').split('\n')[0]);
    process.kill(pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 500));
    // The query cut off by the crash fails; the one after runs on a server started again.
    let rows: { n: number }[] | null = null;
    for (let i = 0; i < 20 && !rows; i++) {
      rows = await db
        .query<{ n: number }>('select n from r')
        .then((r) => r.rows)
        .catch(() => null);
      if (!rows) await new Promise((r) => setTimeout(r, 250));
    }
    assert.deepEqual(rows, [{ n: 7 }]);
  } finally {
    await db.close();
  }
});

test('Postgres stops when the process that started it is killed outright', { skip }, async () => {
  const home = freshHome();
  const index = fileURLToPath(new URL('../src/index.ts', import.meta.url));
  const script = `import { openNative } from ${JSON.stringify(index)};
await openNative({ home: ${JSON.stringify(home)}, log: () => {} });
console.log('ready');
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (d: Buffer) => d.toString().includes('ready') && resolve());
    child.on('exit', () => reject(new Error('the child exited before it was ready')));
  });
  const pidFile = join(home, 'data', 'postmaster.pid');
  const pid = Number(readFileSync(pidFile, 'utf8').split('\n')[0]);
  child.kill('SIGKILL');
  let alive = true;
  for (let i = 0; i < 100 && alive; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, 'Postgres outlived the process that started it');
  assert.equal(existsSync(pidFile), false, 'it shut down cleanly, removing its lock file');
});

test('a second opener joins the running server and leaves it running', { skip }, async () => {
  const home = freshHome();
  const first = await openNative({ home, log: () => {} });
  const second = await openNative({ home, log: () => {} });
  try {
    await first.exec('create table j (n int); insert into j values (1)');
    assert.deepEqual((await second.query('select n from j')).rows, [{ n: 1 }]);
    await second.close();
    assert.deepEqual((await first.query('select n from j')).rows, [{ n: 1 }]);
  } finally {
    await first.close();
  }
});

test('a folder too deep for a socket path gets a short private one instead', () => {
  const deep = join('/Users', 'someone', 'x'.repeat(120));
  const dir = socketDirFor(deep);
  assert.ok(dir.startsWith(tmpdir()));
  assert.ok(Buffer.byteLength(join(dir, '.s.PGSQL.5432')) <= 103);
  assert.equal(socketDirFor(deep), dir, 'the same folder each time');
  assert.equal(socketDirFor('/tmp/h'), join('/tmp/h', 'run'));
});

test('a held background transaction cannot capture a foreground query', { skip }, async () => {
  const db = await openNative({ home: freshHome(), log: () => {} });
  let ready!: (pid: number) => void, resume!: () => void;
  const waiting = new Promise<number>((resolve) => (ready = resolve));
  const release = new Promise<void>((resolve) => (resume = resolve));
  const query = 'select pg_backend_pid() as pid';
  const bg = db.background(() =>
    db.transaction(async (tx) => {
      const pid = (await tx.query<{ pid: number }>(query)).rows[0].pid;
      ready(pid);
      await release;
    })
  );
  try {
    const pid = await Promise.race([waiting, bg]);
    const result = await db.query<{ pid: number }>(query);
    assert.notEqual(result.rows[0].pid, pid);
  } finally {
    resume();
    await bg;
    await db.close();
  }
});
