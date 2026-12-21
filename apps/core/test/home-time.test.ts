import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPastDue } from '@uuli/contract';
import { homeTime, msUntilNextGreetingCheck } from '#lib/home-time.ts';
import { sayBack } from '#lib/keepers/views.ts';
import { zoneFromPath, systemTimezone } from '#lib/server/system-timezone.ts';
import { GET } from '../src/routes/api/time/+server.ts';

test('Home changes greetings at local midnight, 5, noon and 6', () => {
  for (const [time, greeting] of [
    ['04:59', 'Up late'],
    ['05:00', 'Good morning'],
    ['11:59', 'Good morning'],
    ['12:00', 'Good afternoon'],
    ['17:59', 'Good afternoon'],
    ['18:00', 'Good evening'],
    ['23:59', 'Good evening'],
    ['00:00', 'Up late']
  ]) {
    assert.equal(homeTime(new Date('2026-12-21T' + time + ':00Z'), 'UTC').hello, greeting);
  }
});

test('travel crosses the date line and calendar year without changing the instant', () => {
  const at = Date.parse('2026-12-31T17:00:00Z');
  assert.deepEqual(homeTime(at, 'America/Los_Angeles'), {
    hello: 'Good morning',
    day: '2026-12-31',
    today: 'Thursday, 31 Dec'
  });
  assert.equal(homeTime(at, 'America/New_York').hello, 'Good afternoon');
  assert.deepEqual(homeTime(at, 'Asia/Tokyo'), {
    hello: 'Up late',
    day: '2027-01-01',
    today: 'Friday, 1 Jan'
  });
  const due = { day: '2026-12-31' } as const;
  assert.equal(isPastDue(due, new Date(at), 'Asia/Tokyo'), true);
  assert.equal(isPastDue(due, new Date(at), 'America/Los_Angeles'), false);
  const end = '2026-12-31T22:00:00Z';
  assert.equal(isPastDue({ at: end }, new Date(at), 'Asia/Tokyo'), false);
  assert.equal(sayBack(end, new Date(at), 'Asia/Tokyo'), 'today at 7 AM');
  assert.equal(sayBack(end, new Date(at), 'America/New_York'), 'today at 5 PM');
});

test('one timer targets the next boundary and checks at least every 15 minutes', () => {
  for (const hour of [4, 11, 17, 23]) {
    const now = Date.UTC(2026, 11, 31, hour, 59, 59, 900);
    const delay = msUntilNextGreetingCheck(now, 'UTC');
    assert.equal(delay, 200);
    assert.notEqual(homeTime(now, 'UTC').hello, homeTime(now + delay, 'UTC').hello);
  }
  assert.equal(msUntilNextGreetingCheck(Date.UTC(2026, 11, 21, 12), 'UTC'), 900000);
  assert.equal(
    msUntilNextGreetingCheck(Date.parse('2026-03-08T08:59:59Z'), 'America/New_York'),
    1100
  );
});

test('the system zone comes from a validated zoneinfo link, with an uncached local response', async () => {
  for (const zone of ['America/New_York', 'America/Argentina/Buenos_Aires', 'Etc/GMT+3']) {
    assert.equal(zoneFromPath('/var/db/timezone/zoneinfo/' + zone), zone);
  }
  for (const path of ['/etc/localtime', '/zoneinfo/Fake/Nowhere', '/zoneinfo/../UTC'])
    assert.equal(zoneFromPath(path), undefined);
  const response = GET();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { timeZone, now } = await response.json();
  assert.equal(timeZone, systemTimezone());
  assert.equal(typeof now, 'number');
  assert.doesNotThrow(() => homeTime(now, timeZone));
});
