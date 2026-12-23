// Settings' "What Uuli has read", for the calendar: the watcher's sweep reads a made-up Calendar
// database in this file's temp home, and the row is read back from the route the page calls.
if (process.platform === 'linux') await import('../../../packages/platform/test/mac-fixtures.ts');
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import type { ReadSource } from '../src/lib/api.ts';
const { calendarDb } = await import('./calendar-db.ts');
import { useThrowawayHome } from './home.ts';
import { sameVector } from './fake-embed.ts';

const dir = useThrowawayHome('settings-calendar');
process.env.UULI_SCAN_HOME = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { sweepNow } = await import('#lib/server/watch/sweep.ts');
const { GET } = await import('../src/routes/api/forget/+server.ts');

before(() => useEmbedder(sameVector));
after(() => useEmbedder(null));

const NOW = new Date('2026-11-20T09:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const access: AccessChoice = {
  sources: { calendar: true },
  folders: [],
  deep: {
    documents: false,
    searches: false,
    aiPrompts: false,
    fullDisk: false,
    calendar: true
  }
};

/** The calendar's row as the route gives it to Settings. */
async function calendarRow(): Promise<ReadSource | undefined> {
  const listed = (await (await GET()).json()) as { sources: ReadSource[] };
  return listed.sources.find((s) => s.id === 'calendar');
}

/** Events from `NOW`, the first within the day's reach so it also becomes a moment. */
function events(titles: string[]): { title: string; at: Date }[] {
  return titles.map((title, i) => ({ title, at: new Date(NOW.getTime() + HOUR + i * 3 * DAY) }));
}

const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const windows = process.platform === 'win32';

test('the calendar row counts the events of its last read, five and then three, at that read', async () => {
  const mem = await memory();
  await mem.setSetting('access', access);
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false });
  calendarDb(
    process.env.UULI_SCAN_HOME!,
    events(['Pottery class', 'Harbor walk', 'Book club', 'Dentist', 'Ferry trip'])
  );
  await sweepNow({ now: NOW });
  await sweepNow({ now: minutes(2) });
  const five = await calendarRow();
  if (windows) {
    assert.deepEqual([five?.count, five?.last], [0, null], 'no local calendar read on Windows');
    return;
  }
  assert.deepEqual([five?.count, five?.last], [5, minutes(2).toISOString()]);

  calendarDb(process.env.UULI_SCAN_HOME!, events(['Pottery class', 'Harbor walk', 'Book club']));
  await sweepNow({ now: minutes(4) });
  const three = await calendarRow();
  assert.deepEqual([three?.count, three?.last], [3, minutes(4).toISOString()]);
  // The count is the read, not what is held: the processors pruned the events, and the one
  // within reach became a moment.
  assert.deepEqual([three?.events, three?.moments], [0, 1]);
});

test('a scan of the calendar leaves the row at the time and count of its last read', async () => {
  const { scanAll } = await import('#lib/server/sources/scan.ts');
  calendarDb(process.env.UULI_SCAN_HOME!, events(['Pottery class', 'Harbor walk']));
  await sweepNow({ now: minutes(5) });
  const before = await calendarRow();
  const scan = await scanAll(access, {
    now: minutes(5),
    onProgress: () => {},
    scanners: {
      calendar: { kind: 'calendar', label: 'calendar', reads: 'test', run: async () => [] }
    }
  });
  assert.equal(scan.phases.calendar, windows ? 'skipped' : 'done');
  const after = await calendarRow();
  assert.deepEqual(
    [after?.count, after?.last],
    [before?.count, windows ? null : minutes(5).toISOString()]
  );
});

test('forgetting the calendar clears its count until the next read', async () => {
  const { forget } = await import('#lib/server/forget.ts');
  calendarDb(process.env.UULI_SCAN_HOME!, events(['Pottery class', 'Harbor walk']));
  if (windows) {
    // A backup from a computer that could read Calendar. Keep the actual date until Forget.
    const { calendarSource } = await import('#lib/server/sources/calendar.ts');
    await (
      await memory()
    ).mergeSetting('sources', {
      [calendarSource.id]: { window: { events: 2, at: NOW.toISOString() } }
    });
  }
  await sweepNow({ now: minutes(6) });
  assert.equal((await calendarRow())?.count, 2);
  if (windows) assert.equal((await calendarRow())?.last, NOW.toISOString());

  await forget('calendar');
  const forgotten = await calendarRow();
  assert.deepEqual([forgotten?.count, forgotten?.last], [0, null]);

  await sweepNow({ now: minutes(8) });
  assert.equal((await calendarRow())?.count, windows ? 0 : 2);
});
