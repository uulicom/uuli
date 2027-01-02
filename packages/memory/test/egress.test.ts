import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { EgressStart } from '@uuli/contract';
import { EGRESS_KEEP_DAYS, Memory } from '../src/index.ts';

const folders: string[] = [];
after(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString();

const request = (over: Partial<EgressStart> = {}): EgressStart => ({
  purpose: 'chat',
  to: 'claude',
  profile: null,
  model: null,
  tools: false,
  bytes: 1200,
  withheld: [],
  pieces: null,
  ...over
});

/** Moves a row back in time, as if it had been sent that many days ago. */
async function age(m: Memory, id: string, days: number): Promise<void> {
  await m.db.query(`update egress set at = $2 where id = $1`, [id, daysAgo(days)]);
}

async function ledgerIds(m: Memory): Promise<string[]> {
  return (await m.db.query<{ id: string }>(`select id from egress order by id`)).rows.map(
    (r) => r.id
  );
}

test('a ledger row keeps counts and never the words', async () => {
  const m = await Memory.temporary();
  const sent = request({ withheld: [{ category: 'health', count: 2 }], pieces: 14 });
  const id = await m.startEgress(sent);
  await m.finishEgress(id, { ok: true, tokens: 900, ms: 1500 });

  const rows = await m.egress({ limit: 10 });
  assert.equal(rows.length, 1);
  const { at, ...rest } = rows[0];
  assert.ok(Math.abs(Date.parse(at) - Date.now()) < 60_000, `sent now, got ${at}`);
  assert.deepEqual(rest, { id, ...sent, ok: true, tokens: 900, ms: 1500, toolsUsed: [] });

  const columns = await m.db.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'egress'
      order by ordinal_position`
  );
  assert.deepEqual(
    columns.rows.map((c) => c.column_name),
    [
      'id',
      'at',
      'purpose',
      'to_ai',
      'profile',
      'model',
      'tools',
      'bytes',
      'tokens',
      'withheld',
      'pieces',
      'ok',
      'ms',
      'tools_used',
      'seq',
      'input_tokens',
      'output_tokens',
      'chat_id',
      'workflow_id',
      'run_id',
      'stage_id',
      'task_id',
      'agent_id',
      'stage_attempt',
      'cache_read_tokens',
      'cache_write_tokens',
      'cost_usd',
      'acp_agent',
      'turn_only'
    ]
  );
  await m.close();
});

test('workflow ledger round trips IDs, attempts and cache counts without content', async () => {
  const m = await Memory.temporary();
  try {
    const ids = {
      chatId: crypto.randomUUID(),
      workflowId: crypto.randomUUID(),
      runId: crypto.randomUUID(),
      stageId: crypto.randomUUID(),
      taskId: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      stageAttempt: 3
    };
    const sent = request(ids);
    const extra = { prompt: 'private fixture prompt', answer: 'private fixture response' };
    const id = await m.startEgress({ ...sent, ...extra });
    const counts = {
      ok: true,
      costUsd: 0.002,
      tokens: 81,
      inputTokens: 70,
      outputTokens: 11,
      cacheReadTokens: 42,
      cacheWriteTokens: 0,
      ms: 120
    };
    await m.finishEgress(id, { ...counts, ...extra });
    const [{ at, ...row }] = await m.egress({ limit: 1 });
    assert.deepEqual(row, { id, ...sent, ...counts, toolsUsed: [] });
    assert.doesNotMatch(
      JSON.stringify((await m.db.query('select * from egress')).rows),
      /private fixture/
    );
  } finally {
    await m.close();
  }
});

test('a row says which tools ran: none with tools off, could not tell with them on until told', async () => {
  const m = await Memory.temporary();
  const off = await m.startEgress(request({ tools: false }));
  const on = await m.startEgress(request({ tools: true }));
  const told = await m.startEgress(request({ tools: true }));
  await m.finishEgress(on, { ok: true, tokens: 1, ms: 1 });
  await m.finishEgress(told, {
    ok: true,
    tokens: 1,
    ms: 1,
    toolsUsed: [{ server: 'gmail', tool: 'create_draft', n: 1 }]
  });

  const used = new Map((await m.egress({ limit: 10 })).map((r) => [r.id, r.toolsUsed]));
  assert.deepEqual(used.get(off), []);
  assert.equal(used.get(on), null);
  assert.deepEqual(used.get(told), [{ server: 'gmail', tool: 'create_draft', n: 1 }]);
  // Stored, not only read: the start writes the empty list itself.
  const stored = await m.db.query<{ kind: string | null }>(
    `select jsonb_typeof(tools_used) as kind from egress where id = $1`,
    [off]
  );
  assert.equal(stored.rows[0].kind, 'array');
  await m.close();
});

test('a finish that says it could not tell which tools ran stores no list, not a JSON null', async () => {
  const m = await Memory.temporary();
  const id = await m.startEgress(request({ tools: true }));
  await m.finishEgress(id, { ok: true, tokens: 1, ms: 1, toolsUsed: null });

  const stored = await m.db.query<{ kind: string | null }>(
    `select jsonb_typeof(tools_used) as kind from egress where id = $1`,
    [id]
  );
  assert.equal(stored.rows[0].kind, null);
  await m.close();
});

test('a row written before the tools column reads none with tools off and could not tell with them on', async () => {
  const m = await Memory.temporary();
  const off = await m.startEgress(request({ tools: false }));
  const on = await m.startEgress(request({ tools: true }));
  await m.db.query(`update egress set tools_used = null`);

  const used = new Map((await m.egress({ limit: 10 })).map((r) => [r.id, r.toolsUsed]));
  assert.deepEqual(used.get(off), []);
  assert.equal(used.get(on), null);
  await m.close();
});

test('a row left open when the server stopped is finished as not answered, and finished rows keep their ending', async () => {
  const m = await Memory.temporary();
  const open = await m.startEgress(request());
  const answered = await m.startEgress(request());
  await m.finishEgress(answered, { ok: true, tokens: 900, ms: 1500 });
  const failed = await m.startEgress(request());
  await m.finishEgress(failed, { ok: false, tokens: null, ms: 300 });

  await m.finishOpenEgress();

  const endings = new Map(
    (await m.egress({ limit: 10 })).map((r) => [r.id, { ok: r.ok, tokens: r.tokens, ms: r.ms }])
  );
  assert.deepEqual(endings.get(open), { ok: false, tokens: null, ms: null });
  assert.deepEqual(endings.get(answered), { ok: true, tokens: 900, ms: 1500 });
  assert.deepEqual(endings.get(failed), { ok: false, tokens: null, ms: 300 });
  await m.close();
});

test('a request still in flight when open rows are finished keeps the ending it records later', async () => {
  const m = await Memory.temporary();
  const id = await m.startEgress(request());
  await m.finishOpenEgress();
  await m.finishEgress(id, { ok: true, tokens: 40, ms: 900 });

  const [r] = await m.egress({ limit: 1 });
  assert.deepEqual({ ok: r.ok, tokens: r.tokens, ms: r.ms }, { ok: true, tokens: 40, ms: 900 });
  await m.close();
});

/** Sets a row's `at` to an exact time, as written, microseconds included. */
async function setAt(m: Memory, id: string, at: string): Promise<void> {
  await m.db.query(`update egress set at = $2 where id = $1`, [id, at]);
}

/**
 * Pages through the ledger the way the screen does, each page from the last row shown, until a
 * page is short. Stops after 20 pages so a cursor that never moves fails instead of hanging.
 */
async function pageThrough(m: Memory, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let before: string | undefined;
  for (let pages = 0; pages < 20; pages++) {
    const page = await m.egress({ before, limit });
    seen.push(...page.map((r) => r.id));
    if (page.length < limit) break;
    before = page.at(-1)?.id;
  }
  return seen;
}

test('paging keeps two rows sent in the same millisecond on either side of a page edge', async () => {
  const m = await Memory.temporary();
  const [newest, later, earlier, oldest] = [
    await m.startEgress(request()),
    await m.startEgress(request()),
    await m.startEgress(request()),
    await m.startEgress(request())
  ];
  // One millisecond an hour ago, as the screen sees it; the two rows differ only in microseconds.
  const ms = new Date(Date.now() - 3_600_000).toISOString().slice(0, -1);
  await setAt(m, later, `${ms}400Z`);
  await setAt(m, earlier, `${ms}100Z`);
  await age(m, oldest, 1);

  // A page of 2 ends on `later`, so `earlier` is the first row of the next page.
  assert.deepEqual(await pageThrough(m, 2), [newest, later, earlier, oldest]);
  await m.close();
});

test('paging keeps every row of a shared time that a page edge falls inside', async () => {
  const m = await Memory.temporary();
  const newest = await m.startEgress(request());
  const shared = [
    await m.startEgress(request()),
    await m.startEgress(request()),
    await m.startEgress(request())
  ];
  const oldest = await m.startEgress(request());
  const at = new Date(Date.now() - 3_600_000).toISOString();
  for (const id of shared) await setAt(m, id, at);
  await age(m, oldest, 1);

  // Rows that share a time come last written first. A page of 2 ends on the first of them.
  assert.deepEqual(await pageThrough(m, 2), [newest, ...shared.reverse(), oldest]);
  await m.close();
});

test('rows written in one instant list newest first, in the order they were written', async () => {
  const m = await Memory.temporary();
  // Five rows, so ids that happen to sort in write order cannot pass this by chance.
  const written: string[] = [];
  for (let n = 0; n < 5; n++) written.push(await m.startEgress(request()));
  const at = new Date().toISOString();
  for (const id of written) await setAt(m, id, at);

  assert.deepEqual(
    (await m.egress({ limit: 10 })).map((r) => r.id),
    written.reverse()
  );
  await m.close();
});

test('a ledger kept before the write order numbers its rows on open and lists new rows first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-egress-test-'));
  folders.push(dir);
  const first = await Memory.open(dir);
  await first.db.exec(`alter table egress drop column if exists seq`);
  const kept = [await first.startEgress(request()), await first.startEgress(request())];
  await first.close();

  const m = await Memory.open(dir);
  const seqs = await m.db.query<{ id: string; seq: number }>(
    `select id, seq::int as seq from egress order by id`
  );
  assert.deepEqual(seqs.rows.map((r) => r.id).sort(), [...kept].sort(), 'the kept rows stay');
  for (const r of seqs.rows) assert.equal(typeof r.seq, 'number', `${r.id} is numbered`);
  assert.equal(new Set(seqs.rows.map((r) => r.seq)).size, kept.length, 'each number is its own');

  const later = await m.startEgress(request());
  const at = new Date().toISOString();
  for (const id of [...kept, later]) await setAt(m, id, at);
  assert.equal((await m.egress({ limit: 10 }))[0].id, later, 'a row written after comes first');
  await m.close();

  // Opening again adds no second column or sequence.
  const again = await Memory.open(dir);
  const made = await again.db.query<{ n: number }>(
    `select count(*)::int as n from pg_class where relkind = 'S' and relname like 'egress_seq%'`
  );
  assert.equal(made.rows[0].n, 1);
  await again.close();
});

test('the ledger reads newest first and pages back from a row', async () => {
  const m = await Memory.temporary();
  const older = await m.startEgress(request({ purpose: 'mirror' }));
  const newer = await m.startEgress(request({ purpose: 'panel' }));
  await age(m, older, 2);
  await age(m, newer, 1);

  assert.deepEqual(
    (await m.egress({ limit: 10 })).map((r) => r.id),
    [newer, older]
  );
  assert.deepEqual(
    (await m.egress({ limit: 1 })).map((r) => r.id),
    [newer]
  );
  assert.deepEqual(
    (await m.egress({ before: newer, limit: 10 })).map((r) => r.id),
    [older]
  );
  await m.close();
});

test('rows older than the keep window go on the next write and are never shown', async () => {
  const m = await Memory.temporary();
  const old = await m.startEgress(request());
  const kept = await m.startEgress(request());
  await age(m, old, EGRESS_KEEP_DAYS + 1);
  await age(m, kept, EGRESS_KEEP_DAYS - 1);

  // Before anything else is sent, the old row is still stored but not read.
  assert.deepEqual((await ledgerIds(m)).sort(), [old, kept].sort());
  assert.deepEqual(
    (await m.egress({ limit: 10 })).map((r) => r.id),
    [kept]
  );
  assert.deepEqual(await m.egressSummary(daysAgo(100)), [
    { to: 'claude', calls: 1, bytes: 1200, tokens: 0, withheld: 0 }
  ]);

  const next = await m.startEgress(request());
  assert.deepEqual((await ledgerIds(m)).sort(), [kept, next].sort());
  await m.close();
});

test('the developer reset keeps the ledger and clears notes', async () => {
  const m = await Memory.temporary();
  const id = await m.startEgress(request());
  await m.setNotes('due-soon', [{ id: 'n1', text: 'The kiln booking is tomorrow' }]);

  await m.resetGathered();

  assert.deepEqual(await ledgerIds(m), [id]);
  assert.deepEqual(await m.notes(new Date()), []);
  await m.close();
});

test("an ability's notes are replaced on each run and a passed note is not shown", async () => {
  const m = await Memory.temporary();
  const now = new Date();
  const later = (hours: number): string =>
    new Date(now.getTime() + hours * 3_600_000).toISOString();

  await m.setNotes('a', [
    { id: 'n1', text: 'Glaze the bowls' },
    { id: 'n2', text: 'Call the clay supplier' }
  ]);
  await m.setNotes('b', [
    { id: 'm1', text: 'Pottery class at six', about: 'k7', at: later(2) },
    { id: 'm0', text: 'Open studio this morning', at: later(-1) }
  ]);
  await m.setNotes('a', [{ id: 'n3', text: 'Pay for the kiln shelf', at: later(1) }]);

  assert.deepEqual(await m.notes(now), [
    { id: 'n3', ability: 'a', text: 'Pay for the kiln shelf', at: later(1) },
    { id: 'm1', ability: 'b', text: 'Pottery class at six', about: 'k7', at: later(2) }
  ]);
  await m.close();
});

test('the week summary adds up each AI', async () => {
  const m = await Memory.temporary();
  const send = async (over: Partial<EgressStart>, tokens: number): Promise<string> => {
    const id = await m.startEgress(request(over));
    await m.finishEgress(id, { ok: true, tokens, ms: 800 });
    return id;
  };
  await send({ bytes: 1000, withheld: [{ category: 'health', count: 2 }] }, 300);
  await send(
    {
      bytes: 500,
      withheld: [
        { category: 'health', count: 1 },
        { category: 'money', count: 4 }
      ]
    },
    200
  );
  const lastWeek = await send({ bytes: 9000, withheld: [{ category: 'health', count: 9 }] }, 900);
  await age(m, lastWeek, 8);
  await send({ to: 'codex', bytes: 700 }, 50);

  assert.deepEqual(await m.egressSummary(daysAgo(7)), [
    { to: 'claude', calls: 2, bytes: 1500, tokens: 500, withheld: 7 },
    { to: 'codex', calls: 1, bytes: 700, tokens: 50, withheld: 0 }
  ]);
  await m.close();
});

test('a database from before the ledger opens and gains it, with its data kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-egress-test-'));
  folders.push(dir);
  const first = await Memory.open(dir);
  await first.db.exec(`
    insert into nodes (id, type, label) values ('item:1', 'item', 'Kiln log');
    drop table egress;
    drop table notes;
  `);
  await first.close();

  const m = await Memory.open(dir);
  const id = await m.startEgress(request());
  await m.setNotes('a', [{ id: 'n1', text: 'Glaze the bowls' }]);
  assert.deepEqual(await ledgerIds(m), [id]);
  assert.equal((await m.notes(new Date())).length, 1);
  assert.equal((await m.node('item:1'))?.label, 'Kiln log');
  await m.close();
});
