// The Windows screenshots reader on a temp home folder with made-up files, so it runs on any
// system: counts by modified date, in the Mac reader's item shapes.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { windowsScreenshotsScanner } from '../src/scanners/windows/screenshots.ts';
import { ScanSkipped } from '../src/types.ts';
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-20T12:00:00Z');
let home: string;
let cleanup: () => void;
let folder: string;

/** A file in the Screenshots folder, last changed at `at`. */
function shot(name: string, at: string): void {
  const path = join(folder, name);
  writeFileSync(path, '');
  utimesSync(path, new Date(at), new Date(at));
}

before(async () => {
  ({ home, cleanup } = tempHome());
  // A home that is not this user's own has no known folders: Screenshots inside Pictures.
  folder = join(home, 'Pictures', 'Screenshots');
  mkdirSync(join(folder, 'Older'), { recursive: true });
  shot('Screenshot 2026-11-19 093000.png', '2026-11-19T09:30:00Z');
  shot('Screenshot 2026-11-02 101500.png', '2026-11-02T10:15:00Z');
  shot('Snip of a chart.jpg', '2026-10-25T08:00:00Z');
  shot('Screenshot 2025-03-04 120000.png', '2025-03-04T12:00:00Z');
  // More than 24 months back: in the total, in no month.
  shot('Screenshot 2023-01-10 120000.png', '2023-01-10T12:00:00Z');
  // Not an image, and a folder: neither counts.
  shot('notes.txt', '2026-11-19T09:30:00Z');
});

after(() => cleanup());

test('counts screenshots in Pictures by modified date: in total, in 30 days and per month', async () => {
  const items = await windowsScreenshotsScanner.run(ctxFor(home, [], NOW));
  assert.deepEqual(items[0], {
    source: 'screenshots',
    kind: 'screenshots',
    key: 'screenshots',
    label: 'Screenshots',
    text: '5 screenshots on this computer, 3 in the last 30 days.',
    weight: 5,
    facts: { total: 5, last30d: 3 }
  });
  const months = items.filter((i) => i.kind === 'screenshot-month');
  assert.deepEqual(
    months.map((i) => [i.key, i.weight, i.text]),
    [
      ['2026-11', 2, '2 screenshots taken in 2026-11.'],
      ['2026-10', 1, '1 screenshots taken in 2026-10.'],
      ['2025-03', 1, '1 screenshots taken in 2025-03.']
    ]
  );
  assert.equal(windowsScreenshotsScanner.summarize?.(items), 'Counted 5 screenshots');
  assert.doesNotMatch(JSON.stringify(items), /chart|Screenshot 20|notes/);
});

test('no Screenshots folder skips the scanner with the reason', async () => {
  const empty = tempHome();
  try {
    await assert.rejects(
      windowsScreenshotsScanner.run(ctxFor(empty.home, [], NOW)),
      (err) => err instanceof ScanSkipped && /no Screenshots folder/.test(err.message)
    );
  } finally {
    empty.cleanup();
  }
});

test('the last 30 days start at the start of the day 30 days ago, as on the Mac', async () => {
  const own = tempHome();
  try {
    const shots = join(own.home, 'Pictures', 'Screenshots');
    mkdirSync(shots, { recursive: true });
    // Local times, late in the evening, so a cut at the same time of day 30 days back (rather
    // than at that day's start) would leave out the early-morning shot in any time zone.
    const now = new Date(2026, 10, 20, 23, 0);
    for (const [name, at] of [
      ['early on the first day.png', new Date(2026, 9, 21, 2, 0)],
      ['the evening before.png', new Date(2026, 9, 20, 23, 0)]
    ] as const) {
      writeFileSync(join(shots, name), '');
      utimesSync(join(shots, name), at, at);
    }
    const [summary] = await windowsScreenshotsScanner.run(ctxFor(own.home, [], now));
    assert.deepEqual(summary.facts, { total: 2, last30d: 1 });
  } finally {
    own.cleanup();
  }
});
