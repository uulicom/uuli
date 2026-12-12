// Add to Calendar did nothing and said nothing. The route answers why it did not open Calendar,
// and a test or a scratch copy never opens the real one. Invented plans.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('add-to-calendar');

const { memory } = await import('@uuli/memory');
const { POST } = await import('../src/routes/api/keepers/calendar/+server.ts');

const press = async (id: string) => {
  const r = await POST({
    request: new Request('http://x/api/keepers/calendar', {
      method: 'POST',
      body: JSON.stringify({ id })
    })
  } as never);
  return { status: r.status, body: (await r.json()) as { ok: boolean; why?: string } };
};

test('Add to Calendar says why it did not open Calendar, never a quiet yes', async () => {
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, who, due, found) values
     ('p1', 'plan', 'Wine at Bea''s', 'Bea', '2026-11-27T20:00:00Z', now())`
  );
  const here = await press('p1');
  assert.equal(here.status, 200);
  assert.equal(here.body.ok, false);
  assert.match(here.body.why ?? '', /test copy of Uuli/);
  const none = await press('nope');
  assert.equal(none.status, 404);
  assert.match(none.body.why ?? '', /no time/);
});
