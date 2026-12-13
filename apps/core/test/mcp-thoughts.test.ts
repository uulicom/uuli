import { mcpToken } from './mcp-fixture.ts';
// Saving to Uuli over MCP: capture_thought, update_thought, forget_thought,
// list_thoughts and thought_stats through the real handler. Each write is recorded first, passes
// the door, lands as the user's claim in the truth layer, and can be undone.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { useEmbedder } from '@uuli/models';

const dir = mkdtempSync(join(tmpdir(), 'uuli-mcp-thoughts-'));
process.env.UULI_HOME = join(dir, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));

/** A word-count vector: texts that share words land near each other. */
function wordVector(text: string): number[] {
  const v = new Array<number>(384).fill(0);
  for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % 384] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
before(() => useEmbedder(async (texts) => texts.map(wordVector)));
after(() => useEmbedder(null));

const { handleMcp } = await import('../src/lib/server/mcp.ts');
const { memory } = await import('@uuli/memory');
const { thoughtChanges, undoThoughtChange } = await import('../src/lib/server/mcp-thoughts.ts');

let next = 1;
async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await handleMcp(
    new Request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${await mcpToken()}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: next++,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
  );
  const body = (await res.json()) as { result: { content: { text: string }[] } };
  return body.result.content[0].text;
}

/** The user's own claims, as the truth layer holds them: standing, or any status asked for. */
async function own(statuses: string[] = ['standing']) {
  return (await memory()).claims({
    sources: ['you'],
    slots: [null],
    statuses: statuses as ('standing' | 'superseded' | 'ended' | 'retired' | 'undone')[]
  });
}

/** One claim's status now, by id. */
async function statusOf(id: string) {
  return (await (await memory()).claims({ ids: [id] }))[0]?.status;
}

/**
 * A thought tool's JSON, after the fence rule that leads its answer: from the first line that
 * opens an array or an object.
 */
function jsonOf<T>(answer: string): T {
  const at = answer.search(/^[[{]/m);
  return JSON.parse(at < 0 ? answer : answer.slice(at)) as T;
}

/** The user's words inside a thought's fence (`[the user wrote] <their_words_...>...</...>`). */
const wordsOf = (text: string): string =>
  /<(their_words_[0-9a-f]+)>([\s\S]*)<\/\1>/.exec(text)?.[2] ?? text;

/** The id the AI is given for the first thought whose words include `has` (list_thoughts). */
async function thoughtIdOf(has: string): Promise<string> {
  const list = jsonOf<{ id: string; text: string }[]>(await call('list_thoughts'));
  const found = list.find((t) => wordsOf(t.text).includes(has));
  assert.ok(found, `a thought with "${has}" is listed`);
  return found.id;
}

const rows = async (purpose: string) =>
  (
    await (
      await memory()
    ).db.query<{ n: number }>(`select count(*)::int as n from egress where purpose = $1`, [purpose])
  ).rows[0].n;

test("capture_thought saves the user's claim, once, with a ledger row each time", async () => {
  const said = await call('capture_thought', { content: 'I want to run the Lisbon half in March' });
  assert.match(said, /^Saved as /);
  const mine = await own();
  assert.equal(mine.length, 1);
  assert.equal(mine[0].words, 'I want to run the Lisbon half in March');
  assert.match(mine[0].evidence[0] ?? '', /^you:capture:/, 'it rests on the logged capture');

  const again = await call('capture_thought', {
    content: '  I want to run the Lisbon half   in March '
  });
  assert.match(again, /already had this/);
  assert.equal((await own()).length, 1);
  assert.equal(await rows('mcp:capture_thought'), 2);
});

test('a pasted key is never saved', async () => {
  const said = await call('capture_thought', {
    content: 'my key is sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'
  });
  assert.match(said, /did not keep this/);
});

test('list_thoughts and thought_stats show what was saved', async () => {
  const list = jsonOf<{ id: string; text: string; from: string }[]>(await call('list_thoughts'));
  assert.ok(list.some((t) => wordsOf(t.text).includes('Lisbon') && t.from === 'your AI'));
  const near = jsonOf<{ text: string }[]>(await call('list_thoughts', { about: 'Lisbon running' }));
  assert.ok(wordsOf(near[0].text).includes('Lisbon'));
  const stats = jsonOf<{ total: number; by_origin: Record<string, number> }>(
    await call('thought_stats')
  );
  assert.ok(stats.total >= 1);
  assert.ok(stats.by_origin['your AI'] >= 1);
  // Each recorded under its own way out.
  assert.equal(await rows('mcp:list_thoughts'), 2);
  assert.equal(await rows('mcp:thought_stats'), 1);
});

test('update_thought ends the old words and Undo brings them back', async () => {
  const [old] = (await own()).filter((c) => c.text.includes('Lisbon'));
  const said = await call('update_thought', {
    id: await thoughtIdOf('Lisbon'),
    content: 'I want to run the Lisbon half in April'
  });
  assert.match(said, /^Changed /);
  assert.equal(await rows('mcp:update_thought'), 1);
  // The new words replace the old claim, by id.
  assert.equal(await statusOf(old.id), 'superseded');
  const [april] = (await own()).filter((c) => c.text.includes('April'));
  assert.ok(april);
  const change = (await thoughtChanges()).find((c) => c.kind === 'update');
  assert.ok(change);
  assert.equal(await undoThoughtChange(change.id), true);
  assert.equal(await statusOf(old.id), 'standing');
  assert.ok(!(await own()).some((c) => c.id === april.id), 'the new words no longer stand');
});

test('forget_thought takes one away and Undo puts it back', async () => {
  const [b] = (await own()).filter((x) => x.text.includes('Lisbon'));
  assert.match(await call('forget_thought', { id: await thoughtIdOf('Lisbon') }), /^Forgot /);
  assert.equal(await rows('mcp:forget_thought'), 1);
  assert.equal(await statusOf(b.id), 'retired');
  const change = (await thoughtChanges()).find((c) => c.kind === 'forget');
  assert.ok(change);
  assert.equal(await undoThoughtChange(change.id), true);
  assert.equal(await statusOf(b.id), 'standing');
  assert.equal(await undoThoughtChange(change.id), false);
});

test('with a due date the thought also goes on the list', async () => {
  await call('capture_thought', { content: 'Book the dentist', due: '2026-12-20' });
  const mem = await memory();
  const k = await mem.db.query<{ title: string }>(
    `select title from keepers where kind = 'remember' and title = 'Book the dentist'`
  );
  assert.equal(k.rows.length, 1);
});

test('with the switch off nothing is saved', async () => {
  const mem = await memory();
  await mem.mergeSetting('access', { sources: {}, folders: [], aiSaves: false });
  const said = await call('capture_thought', { content: 'Something new to keep' });
  assert.match(said, /turned off/);
  assert.ok(!(await own()).some((c) => c.text === 'Something new to keep'));
  await mem.mergeSetting('access', { aiSaves: true });
});

test('ids a forget is handed must be a thought the user saved', async () => {
  assert.match(await call('forget_thought', { id: 'obs:nothing' }), /no saved thought/);
});

test('a newer telling of nearly the same thought is saved beside the older one: only update_thought replaces', async () => {
  const first =
    'Remember that the boat trailer needs new tyres before the summer trip to the lake house';
  await call('capture_thought', { content: first });
  const [old] = (await own()).filter((c) => c.text === first);
  const said = await call('capture_thought', { content: `${first} soon` });
  assert.doesNotMatch(said, /replacing /);
  // No meaning test decides it is the same thought: the older one stands until the AI names it.
  assert.equal(await statusOf(old.id), 'standing');
  assert.ok((await own()).some((c) => c.text === `${first} soon`));
  const change = (await thoughtChanges()).find((c) => c.text === `${first} soon`);
  assert.ok(change);
  assert.equal(await undoThoughtChange(change.id), true);
  assert.ok(!(await own()).some((c) => c.text === `${first} soon`));
  assert.equal(await statusOf(old.id), 'standing');
});

test('why_believe says what a thought rests on, by kind and date, never other words', async () => {
  const why = jsonOf<{ written_by: string; rests_on: { source: string; kind: string }[] }>(
    await call('why_believe', { id: await thoughtIdOf('boat trailer') })
  );
  assert.match(why.written_by, /your AI/);
  assert.ok((await rows('mcp:why_believe')) >= 1);
  assert.ok(why.rests_on.some((r) => r.source === 'you' && r.kind === 'capture'));
  assert.match(await call('why_believe', { id: 'nothing' }), /holds nothing with the id/);
});

test("list_thoughts gives a thought in the user's own words, a person's name as they wrote it", async () => {
  const mem = await memory();
  await mem.upsertNodes([
    { id: 'e:tobin-farrow', type: 'entity', label: 'Tobin Farrow', facts: { kind: 'person' } }
  ]);
  const words = "Tobin Farrow's birthday is on the ninth";
  await call('capture_thought', { content: words });
  const list = jsonOf<{ text: string }[]>(await call('list_thoughts'));
  assert.ok(list.some((t) => wordsOf(t.text) === words));
});
