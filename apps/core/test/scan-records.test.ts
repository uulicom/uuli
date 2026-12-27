import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UuliEvent, RawItem } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('scan-records');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { memory } = await import('@uuli/memory');
const { admit } = await import('#lib/server/core/door.ts');
const { sanitizeScan } = await import('#lib/server/scan-records.ts');
const { featureEvents } = await import('#lib/server/diagnostic-features.ts');
const { observeDiagnostics, withHistory } = await import('#lib/server/diagnostics.ts');
const at = '2026-11-20T09:00:00.000Z';
const device = (key: string): RawItem => ({
  source: 'system',
  kind: 'device',
  key,
  label: key,
  text: key,
  weight: 1
});
function event(item: RawItem): UuliEvent {
  return {
    source: 'system',
    kind: 'item',
    id: `system:${item.key}`,
    at,
    seen: at,
    handles: [item.key],
    body: { itemId: item.key, item: { ...item } }
  };
}
const source = { id: 'system', runs: 'scan' } as const;
test('repairs device text before indexing and preserves valid Unicode', async () => {
  const valid = device('🎧');
  const [clean, untouched] = await sanitizeScan([
    { ...device('Box\0B'), tokens: ['\uD800'], facts: { ['k\0']: '\uDC00' }, body: '😀\0' },
    valid
  ]);
  assert.equal(untouched, valid);
  assert.deepEqual(clean, { ...device('Box�B'), tokens: ['�'], facts: { 'k�': '�' }, body: '😀�' });
  assert.equal((await admit(source, [event(clean)])).admitted, 1);
});
test('a long scan lets queued work run between records without reordering them', async (t) => {
  let clock = performance.now();
  t.mock.method(performance, 'now', () => clock);
  let served = false;
  const items = Array.from({ length: 1024 }, (_, i) => device(String(i)));
  items[0] = {
    ...items[0],
    get text() {
      clock += 20;
      setImmediate(() => (served = true));
      return 'first';
    }
  };
  items.push({
    ...device('last'),
    get text() {
      assert.ok(served, 'queued work should run before the last item');
      return 'last';
    }
  });
  const cleaned = await sanitizeScan(items);
  assert.deepEqual(
    cleaned.map((item) => item.key),
    items.map((item) => item.key)
  );
});
test('a failed batch keeps good neighbors in order, even with multiple bad rows', async (t) => {
  const db = openHistory(root);
  t.after(() => db.close());
  const reports: unknown[] = [];
  observeDiagnostics((row) => {
    if (row.event === 'scan.record') reports.push(row.data);
  });
  const good = ['A', 'B', 'C'].map((k) => event(device(k)));
  const bad = { ...event(device('secret name')), at: 'invalid' };
  const result = await withHistory(db, () =>
    admit(source, [good[0], bad, good[1], event(device('bad\0name')), good[2]])
  );
  assert.equal(result.admitted, 3);
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.written, good);
  const rows = await (await memory()).snapshot(['system']);
  assert.deepEqual(
    rows
      .filter((r) => r.itemId !== 'Box�B')
      .sort((a, b) => a.seq - b.seq)
      .map((r) => r.itemId),
    ['A', 'B', 'C']
  );
  assert.deepEqual(
    reports,
    ['22007', '22021'].map((code) => ({
      source: 'system',
      recordType: 'device',
      code,
      outcome: 'skipped'
    }))
  );
  await assert.rejects(admit({ id: 'system', runs: { everyMinutes: 1 } }, [bad]));
  await assert.rejects(admit(source, [{ ...bad, kind: 'gone' }]));
});
test('wire schema rejects arbitrary data', () => {
  const data = { source: 'system', recordType: 'device', outcome: 'skipped', code: '22021' };
  const schema = featureEvents['scan.record'];
  assert.ok(schema.safeParse(data).success);
  for (const key of [...Object.keys(data), 'message'])
    assert.equal(schema.safeParse({ ...data, [key]: 'personal data' }).success, false);
});
