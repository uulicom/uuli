// The Day page's lines (src/lib/day/lines.ts). The page prints "title · site" when pageDetail
// returns a site, and the title alone when it returns null; an empty today says why under
// "Nothing noted yet today." with emptyTodayLine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Day } from '@uuli/contract';
import { dayTabs, emptyTodayLine, pageDetail } from '#lib/day/lines.ts';

test('a page line names its site once, and a real page title still shows its site', () => {
  const cases: { state: string; title: string; detail: string | null; site: string | null }[] = [
    {
      state: 'searches and pages off: the site stands in for the title',
      title: 'studio.youtube.com',
      detail: 'studio.youtube.com',
      site: null
    },
    {
      state: 'searches and pages on, a real title',
      title: 'YouTube Studio: Rust & Spokes',
      detail: 'studio.youtube.com',
      site: 'studio.youtube.com'
    },
    {
      state: 'a real title equal to the site in another case, with padding',
      title: ' Discord.com ',
      detail: 'discord.com',
      site: null
    },
    { state: 'no detail', title: 'Weekly notes', detail: null, site: null },
    { state: 'an empty detail', title: 'Weekly notes', detail: '', site: null }
  ];
  for (const c of cases) assert.equal(pageDetail(c.title, c.detail), c.site, c.state);
});

test('an empty today with noting off says Uuli is not noting your day', () => {
  assert.equal(
    emptyTodayLine({ on: false, paused: false, pausedUntil: null }),
    "Uuli isn't noting your day, so nothing is read. You can start it at the foot of the sidebar."
  );
});

test('an empty today on a breather says until when, or until the user is back', () => {
  // 3:15 PM on this computer's clock, whatever its zone.
  const until = new Date(2026, 10, 27, 15, 15).toISOString();
  assert.equal(
    emptyTodayLine({ on: true, paused: true, pausedUntil: until }),
    'Uuli is on a breather until 3:15 PM, so nothing is read until then.'
  );
  assert.equal(
    emptyTodayLine({ on: true, paused: true, pausedUntil: null }),
    'Uuli is on a breather until you are back, so nothing is read.'
  );
});

test('an empty today while Uuli notes, or before the watcher is read, gives no reason', () => {
  const builds = 'While Uuli notes your day, it builds up here hour by hour.';
  assert.equal(emptyTodayLine({ on: true, paused: false, pausedUntil: null }), builds);
  assert.equal(emptyTodayLine(null), builds);
});

test('the day tabs run in time order, with today among them and days ahead after it', () => {
  // The server lists noted days newest first, a coming event's day ahead of today among them.
  const noted: Day[] = ['2026-12-09', '2026-12-02', '2026-11-27'];
  assert.deepEqual(dayTabs(noted, '2026-12-03', null), [
    '2026-11-27',
    '2026-12-02',
    '2026-12-03',
    '2026-12-09'
  ]);
  // At most `max`, the nearest today kept, and the day shown is never dropped.
  const many: Day[] = ['2026-12-02', '2026-12-01', '2026-11-30', '2026-10-01'];
  assert.deepEqual(dayTabs(many, '2026-12-03', null, 3), [
    '2026-12-01',
    '2026-12-02',
    '2026-12-03'
  ]);
  assert.deepEqual(dayTabs(many, '2026-12-03', '2026-10-01', 3), [
    '2026-10-01',
    '2026-12-02',
    '2026-12-03'
  ]);
});
