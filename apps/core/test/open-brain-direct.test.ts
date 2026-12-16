// Exercise the generated read-only SQL on a throwaway Postgres table. No cloud connection.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('open-brain-direct', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { POST } = await import('../src/routes/api/import/open-brain/+server.ts');
const { DELETE } = await import('../src/routes/api/import/+server.ts');
const { importedCount, removeOpenBrain } = await import('../src/lib/server/import/open-brain.ts');
const { updateGate } = await import('../src/lib/server/updates.ts');
const mem = await memory();
useEmbedder(async (texts) => texts.map(() => [1, ...Array(383).fill(0)]));
const original = globalThis.fetch;
const project = 'a'.repeat(20);
const token = 'sbp_' + 'v0_' + 'd'.repeat(40);
const ledger = () => mem.egress({ limit: 100 });
function request(body: object = { project, token }) {
  return POST({
    request: new Request('http://localhost/api/import/open-brain', {
      method: 'POST',
      body: JSON.stringify(body)
    })
  });
}
async function lines(response: Response) {
  const raw = await response.text();
  assert.ok(!raw.includes(token) && !raw.includes('private thought'));
  return raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}
beforeEach(async () => {
  await removeOpenBrain();
  await mem.db.query('delete from egress');
  await mem.db.query('drop table if exists public.thoughts');
  await mem.db.query(
    "create table public.thoughts(id uuid primary key default gen_random_uuid(),content text,created_at timestamptz default '2026-02-04T20:00:00Z')"
  );
});
after(() => {
  globalThis.fetch = original;
  useEmbedder(null);
});

// Run the same parameterized statements sent to Supabase.
function server(
  transform?: (rows: Record<string, unknown>[], n: number) => Response | Promise<Response>
) {
  const errors: string[] = [];
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (
      !String(body.query).trim().startsWith('select ') ||
      !body.query.includes('public.thoughts') ||
      init?.body?.toString().includes(token) ||
      String(url) !==
        'https://api.supabase.com/v1/projects/' + project + '/database/query/read-only' ||
      init?.method !== 'POST' ||
      init.redirect !== 'error' ||
      init.credentials !== 'omit' ||
      new Headers(init.headers).get('authorization') !== 'Bearer ' + token
    )
      errors.push('credentials');
    const records = await ledger();
    if (!records.some((r) => r.ok === null && r.purpose === 'open-brain' && r.pieces === 0))
      errors.push('ledger');
    const { rows } = await mem.db.query<Record<string, unknown>>(body.query, body.parameters);
    if (JSON.stringify(rows).includes('private thought')) errors.push('restricted');
    calls++;
    return transform ? transform(rows, calls) : Response.json(rows, { status: 201 });
  };
  return errors;
}

test('every ID in a collection larger than 10,000 arrives once, even on short pages', async () => {
  const { readThoughts } = await import('../src/lib/server/ai/open-brain.ts');
  await mem.db.query(
    "insert into public.thoughts(content) select 'Walk ' || i from generate_series(1,10011) as i"
  );
  const errors = server((rows) => Response.json(rows.slice(0, 149)));
  const ids = new Set<string>();
  await readThoughts(
    { ref: project, token },
    new AbortController().signal,
    (total, restricted) => {
      assert.equal(total, 10011);
      assert.equal(restricted, 0);
    },
    async (rows) => {
      for (const row of rows) ids.add(row.id);
    }
  );
  assert.deepEqual(errors, []);
  assert.equal(ids.size, 10011);
});

test('walks over 10,000 eligible thoughts, preserving dates and counting every outcome', async () => {
  await mem.db.query('alter table public.thoughts add column sensitivity_tier text');
  await mem.db.query(
    "insert into public.thoughts(content) select 'A shared picnic' from generate_series(1,10001)"
  );
  const prefix = 'The picnic will be at Willow Park. '.repeat(140);
  const secret = 'sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH';
  await mem.db.query(
    "insert into public.thoughts(content,sensitivity_tier) values($1,null),($2,'normal'),('private thought','restricted'),('  ',null),($3,null)",
    [prefix + 'Maple', prefix + 'Oak', secret]
  );
  const errors = server();
  const stream = await lines(
    await request({
      project: 'https://supabase.com/dashboard/project/' + project + '/editor',
      token
    })
  );
  assert.deepEqual(errors, []);
  assert.equal(stream[0].phase, 'reading');
  assert.ok(stream.length > 40);
  assert.deepEqual(stream.at(-1), {
    phase: 'done',
    ok: true,
    total: 10005,
    restricted: 1,
    found: 10005,
    imported: 3,
    already: 10000,
    updated: 0,
    kept: 0,
    deleted: 0,
    review: 0,
    empty: 1,
    held: { credentials: 1 }
  });
  const claims = await mem.claims({ sources: ['you'] });
  assert.ok(
    claims.some((c) => c.text === prefix + 'Oak' && c.validFrom === '2026-02-04T20:00:00.000Z')
  );
  assert.ok(claims.some((c) => c.text === prefix + 'Maple'));
  assert.ok(!(await ledger()).some((r) => JSON.stringify(r).includes(token)));
  assert.equal(await importedCount(), 3);
});

test('handles standard projects, a smaller page and a retry without losing or duplicating rows', async () => {
  await mem.db.query("insert into public.thoughts(content) values('Kayaking'),('Cycling')");
  const errors = server((rows, n) =>
    n === 1
      ? new Response(null, { status: 503 })
      : n === 3
        ? new Response(null, { status: 413 })
        : Response.json(rows)
  );
  const response = await lines(
    await request({ project: 'https://' + project + '.supabase.co', token })
  );
  assert.equal(response.at(-1).imported, 2);
  assert.deepEqual(errors, []);
  const again = (await lines(await request())).at(-1);
  assert.equal(again.already, 2);
  assert.equal(again.imported, 0);
  assert.equal(await importedCount(), 2);
});

test('rejects missing, repeated, changed and restricted rows instead of declaring success', async () => {
  await mem.db.query("insert into public.thoughts(content) values('One'),('Two')");
  for (const bad of [
    'missing',
    'duplicate',
    'changed',
    'changed after',
    'restricted',
    'echo',
    'filtered'
  ]) {
    server((rows, n) => {
      if (n === 1 && bad === 'filtered') rows[0].filtered = true;
      if (n === 2) {
        if (bad === 'missing') rows.length = 0;
        if (bad === 'duplicate') rows[1] = rows[0];
        if (bad === 'changed') rows[0].revision = '0';
        if (bad === 'restricted') rows[0].sensitivity_tier = 'restricted';
        if (bad === 'echo') rows[0].content = token;
      }
      if (n === 3 && bad === 'changed after') rows[0].revision = 'f'.repeat(64);
      return Response.json(rows);
    });
    assert.equal((await lines(await request())).at(-1).phase, 'error', bad);
  }
});

test('only the approved endpoint gets the token and remote errors stay private', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(token, { status: 403 });
  };
  for (const body of [
    { project, token: 'sb_secret_' + 'test'.repeat(10) },
    { project, token: 'postgres://postgres@db' },
    { project: 'https://' + project + '.supabase.co/functions/v1/open-brain-mcp', token },
    { project: 'https://' + project + '.supabase.co.attacker.example', token },
    { project, token, query: 'select 1' }
  ]) {
    assert.equal((await request(body)).status, 400);
  }
  assert.equal(calls, 0);
  assert.equal((await lines(await request())).at(-1).phase, 'error');
  assert.equal(calls, 1);
  assert.equal((await ledger())[0]?.ok, false);
});

test('cancelling a stream stops remote work and releases the import and restart guards', async () => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  globalThis.fetch = async (_, init) => {
    started.resolve();
    return new Promise((_, reject) =>
      init?.signal?.addEventListener('abort', () => {
        stopped.resolve();
        reject(new Error('aborted'));
      })
    );
  };
  const stream = await request();
  await started.promise;
  assert.equal(updateGate.writes, 1);
  assert.equal((await request()).status, 409);
  assert.equal((await DELETE()).status, 409);
  await stream.body!.cancel();
  await stopped.promise;
  for (let i = 0; i < 100 && updateGate.writes; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(updateGate.writes, 0);
  server();
  assert.equal((await lines(await request())).at(-1).total, 0);
});

test('a real import stream accounts for each conflict once and reports the updated count', async () => {
  const { notRight } = await import('#lib/server/truth/bind.ts');
  const { PATCH } = await import('../src/routes/api/import/open-brain/+server.ts');
  await mem.db.query(
    "insert into public.thoughts(content) values ('Orchard opens Monday'), ('Show begins at noon')"
  );
  const errors = server();
  assert.equal((await lines(await request())).at(-1).imported, 2);
  const orchard = (await mem.claims({ sources: ['you'], statuses: ['standing'] })).find(
    (c) => c.text === 'Orchard opens Monday'
  )!;
  await notRight(orchard.id, { words: 'Orchard opens Tuesday' });
  await mem.db.query(
    "update public.thoughts set content=case when content='Orchard opens Monday' then 'Orchard opens Friday' else 'Show begins at sunset' end"
  );
  const stream = await lines(await request());
  const reviews = stream.flatMap((s) => s.conflicts ?? []);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].local, 'Orchard opens Tuesday');
  const { key, incoming, at } = reviews[0];
  assert.equal(incoming, 'Orchard opens Friday');
  assert.equal(stream.at(-1).review, 1);
  assert.equal(stream.at(-1).updated, 1);
  const resp = await PATCH({
    request: new Request('http://localhost/api/import/open-brain', {
      method: 'PATCH',
      body: JSON.stringify({ key, incoming, at, choice: 'remote' })
    })
  });
  assert.equal(resp.status, 200);
  assert.equal((await lines(await request())).at(-1).already, 2);
  assert.deepEqual(errors, []);
});
