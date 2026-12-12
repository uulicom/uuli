// What a purge and a rule's switch do to what is already stored: a sign-in code is dropped only
// from a message or an alert, a built-in topic switched on deletes nothing (the user's AI applies
// it), a development reset waits for a write in flight, and the door's secrets check judges a
// Remember. Every event here is made up.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Guardrail, JsonValue, RawItem, UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('never-store-purge', { scan: true });

const { memory } = await import('@uuli/memory');
const { doorDecision, judge } = await import('#lib/server/core/door.ts');
const { purgeByRules, resetForTrial } = await import('#lib/server/purge.ts');
const { inLogTurn } = await import('#lib/server/processors/run.ts');
const { YOU } = await import('#lib/server/you.ts');
const { GET: readRoute, POST: saveRoute } = await import('../src/routes/api/guardrails/+server.ts');

const AT = '2026-11-20T09:00:00.000Z';

const live = (native: string, text: string, kind = 'message'): UuliEvent => ({
  id: `messages:${native}`,
  at: AT,
  seen: AT,
  source: 'messages',
  kind,
  handles: [],
  body: { text, fromMe: false }
});

function scanned(itemId: string, label: string): UuliEvent {
  const item = {
    source: 'files',
    kind: 'file',
    key: `~/Documents/${label}`,
    label,
    text: 'A PDF in Documents',
    weight: 1
  } satisfies RawItem;
  const body: { [key: string]: JsonValue } = { itemId, item };
  return {
    id: `files:${itemId}@${AT}`,
    at: AT,
    seen: AT,
    source: 'files',
    kind: 'item',
    handles: [],
    body
  };
}

async function ids(table: 'events' | 'moments' | 'app_history'): Promise<string[]> {
  const r = await (await memory()).db.query<{ id: string }>(`select id from ${table} order by id`);
  return r.rows.map((x) => x.id);
}

beforeEach(async () => {
  const mem = await memory();
  await mem.resetGathered();
  await mem.db.query(`delete from chat_messages`);
  await mem.db.query(`delete from chats`);
  for (const g of await mem.guardrails())
    await mem.db.query(`delete from guardrails where id = $1`, [g.id]);
});

test("the purge's door decision drops a sign-in code only from a message or an alert, and leaves stored codes to their own purge", async () => {
  const code = 'G-482913 is your Google verification code.';
  const asMessage = doorDecision(live('5', code), { runs: 'live' }, []);
  assert.deepEqual(asMessage, { action: 'drop', category: 'credentials' });
  assert.equal(doorDecision(live('5', code, 'file'), { runs: 'live' }, []).action, 'keep');

  const mem = await memory();
  await mem.appendEvents([live('5', code)]);
  assert.equal((await purgeByRules()).events, 0);
  assert.deepEqual(await ids('events'), ['messages:5']);
});

test('a topic never switched reads as off, the secrets check has no switch, and switching one on deletes nothing', async () => {
  const on = async () => {
    const res = await readRoute();
    const { builtins } = (await res.json()) as { builtins: Guardrail[] };
    return builtins.flatMap((b) => (b.enabled ? [b.category] : []));
  };
  assert.deepEqual(await on(), []);
  const mem = await memory();
  await mem.appendEvents([scanned('lab', 'Diagnosis letter'), scanned('bread', 'Bread rota')]);

  await saveRoute({
    request: new Request('http://127.0.0.1/api/guardrails', {
      method: 'POST',
      body: JSON.stringify({ id: 'builtin:health', enabled: true })
    })
  } as Parameters<typeof saveRoute>[0]);

  // A topic is applied by the user's AI to what it writes, never by deleting what is kept.
  assert.deepEqual(await on(), ['health']);
  assert.deepEqual(await ids('events'), ['files:bread@' + AT, 'files:lab@' + AT]);
});

test('a development reset waits for a write in flight, so the write cannot undo it', async () => {
  const mem = await memory();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const write = inLogTurn(async () => {
    await held;
    await mem.appendEvents([live('7', 'Written while the reset waits')]);
  });
  const reset = resetForTrial();
  // Time for a reset that does not wait to finish first; one that waits cannot finish before the
  // write is let go.
  let done = false;
  void reset.then(() => (done = true));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(done, false, 'the reset waits for the write in flight');
  release();
  await Promise.all([write, reset]);
  assert.deepEqual(await ids('events'), []);
});

// Regression, not new behaviour: kept so the guard stays tested.
test("the door's secrets check judges a Remember like any other item", async () => {
  assert.deepEqual(
    await judge(YOU, {
      text: 'my api key is sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789'
    }),
    { action: 'drop', category: 'credentials' }
  );
  assert.equal((await judge(YOU, { text: 'remember the kiln key' })).action, 'keep');
});
