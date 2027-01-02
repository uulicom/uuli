// 90 days and chosen days on the Usage page: local calendar days, clock changes, limits and what the
// ledger can answer for. Every request here is invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { addDays, dayOf, HOUR_MS, startOfDay, type Day } from '@uuli/contract';
import type { Span } from '#lib/usage/span.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('usage-span', { closeMemory: true });
const { EGRESS_KEEP_DAYS, memory } = await import('@uuli/memory');
const { bucketStarts, keptSince, previousRange, spanEnd, tokenReport, tokenSummary } =
  await import('#lib/server/ai/usage.ts');
const { GET } = await import('../src/routes/api/usage/+server.ts');
const { GET: SUMMARY } = await import('../src/routes/api/usage/summary/+server.ts');
const { change, coverageNote, earlierNote, earlierWhen, hourly, knownFrom, spanOf } =
  await import('#lib/usage/report.ts');
const { KEEP_DAYS, oldestDay, PAGE_PERIODS, PERIODS, rangeProblem, spanKey, spanQuery, spanWords } =
  await import('#lib/usage/span.ts');
const { followPeriod, PERIOD_KEY, savedPeriod, savedSpan, savePeriod, saveSpan, SPAN_KEY } =
  await import('#lib/usage/preferences.ts');
const popup = await import('#lib/usage/glance.ts');

const mem = await memory();
beforeEach(() => mem.db.query('delete from egress'));
/** Each new request deletes rows past the keep window, so write the oldest last. */
async function write(at: number, tokens: number | null) {
  const id = await mem.startEgress({
    to: 'claude',
    purpose: 'chat',
    profile: 'private-path',
    tools: false,
    bytes: 1,
    withheld: [],
    pieces: null,
    model: 'model-a'
  });
  await mem.finishEgress(id, { ok: true, tokens, ms: 1 });
  await mem.db.query('update egress set at=$2 where id=$1', [id, new Date(at).toISOString()]);
}
function inZone(zone: string, run: () => void) {
  const was = process.env.TZ;
  try {
    process.env.TZ = zone;
    run();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}
const range = (from: string, to: string) => ({ from: from as Day, to: to as Day });
const hours = (ms: number) => ms / HOUR_MS;

test('the page, the server and the ledger agree on how long requests are kept', () => {
  assert.equal(KEEP_DAYS, EGRESS_KEEP_DAYS);
  assert.deepEqual(PAGE_PERIODS, ['24h', '7d', '30d', '90d']);
  assert.deepEqual(PERIODS, ['24h', '7d', '30d']);
  assert.deepEqual(popup.PERIODS, PERIODS);
});

test('90 days are 90 local midnights, across both clock changes', () => {
  for (const zone of ['America/New_York', 'Europe/Berlin', 'Australia/Lord_Howe', 'Asia/Tokyo'])
    inZone(zone, () => {
      for (const now of [new Date(2026, 3, 20, 9, 30), new Date(2026, 10, 20, 23, 30)]) {
        const starts = bucketStarts('90d', now);
        assert.equal(starts.length, 90);
        starts.forEach((at, i) => {
          const day = new Date(at);
          assert.deepEqual([day.getHours(), day.getMinutes()], [0, 0]);
          assert.equal(dayOf(at), addDays(dayOf(now), i - 89));
        });
        // The first day is always kept whole, whatever the clocks did since.
        assert.ok(keptSince(now) < starts[0]);
        assert.equal(spanEnd('90d', now), +now + 1);
      }
    });
});

test('chosen days include both ends, and a changed day keeps its own length', () => {
  inZone('America/New_York', () => {
    const now = new Date(2026, 10, 20, 12);
    for (const [from, to, length] of [
      ['2026-03-07', '2026-03-09', 71],
      ['2026-10-31', '2026-11-02', 73]
    ] as const) {
      const span = range(from, to);
      const starts = bucketStarts(span, now);
      assert.deepEqual(starts.map(dayOf), [from, addDays(from as Day, 1), to]);
      assert.equal(hours(spanEnd(span, now) - starts[0]), length);
      const before = previousRange(span, now);
      assert.equal(before.until, starts[0]);
      assert.equal(dayOf(before.from), addDays(from as Day, -3));
    }
  });
});

test('one chosen day is split into its real hours', () => {
  const now = new Date(2026, 11, 1, 12);
  const count = (zone: string, day: string) => {
    let n = 0;
    inZone(zone, () => {
      const starts = bucketStarts(range(day, day), now);
      n = starts.length;
      assert.equal(starts[0], +startOfDay(day as Day));
      assert.ok(starts.every((at, i) => dayOf(at) === day && at === starts[0] + i * HOUR_MS));
    });
    return n;
  };
  assert.equal(count('America/New_York', '2026-03-08'), 23);
  assert.equal(count('America/New_York', '2026-06-08'), 24);
  assert.equal(count('America/New_York', '2026-11-01'), 25);
  // Half an hour is added here, so the last column is half an hour long.
  assert.equal(count('Australia/Lord_Howe', '2026-04-05'), 25);
  // Midnight itself is skipped here, so the day starts at 1 AM.
  assert.equal(count('America/Santiago', '2026-09-06'), 23);
});

test('a span that reaches today stops now, and so does the one it is compared with', () => {
  inZone('America/New_York', () => {
    const now = new Date(2026, 10, 2, 9, 30);
    const today = bucketStarts(range('2026-11-02', '2026-11-02'), now);
    assert.equal(today.length, 10);
    assert.equal(spanEnd(range('2026-11-01', '2026-11-02'), now), +now + 1);
    assert.deepEqual(previousRange(range('2026-11-01', '2026-11-02'), now), {
      from: +new Date(2026, 9, 30),
      until: +new Date(2026, 9, 31, 9, 30)
    });
    const midnight = new Date(2026, 10, 2);
    assert.equal(bucketStarts(range('2026-11-02', '2026-11-02'), midnight).length, 1);
  });
});

test('the earlier period is named by its real days, and by its time when it stops partway', () => {
  inZone('America/New_York', () => {
    const when = (span: Span, now: Date) => {
      const comparison = { ...previousRange(span, now), complete: true };
      const period = typeof span === 'string' ? span : 'custom';
      return earlierWhen({ period, comparison }, now);
    };
    const now = new Date(2026, 10, 2, 9, 30);
    // 24 elapsed hours cross the hour that repeats on 1 Nov, so the clock reads an hour later.
    assert.equal(when('24h', now), '31 Oct, 10:30 AM to 1 Nov, 9:30 AM');
    assert.equal(when('7d', now), '20 Oct to 9:30 AM on 26 Oct');
    assert.equal(when(range('2026-11-02', '2026-11-02'), now), '1 Nov until 9:30 AM');
    // Whole days, one of them 25 hours long and one 23.
    assert.equal(when(range('2026-11-01', '2026-11-01'), now), '31 Oct');
    assert.equal(when(range('2026-03-09', '2026-03-10'), now), '7 Mar to 8 Mar');
    // At midnight nothing of today has passed, and nothing of the day before is compared.
    const midnight = new Date(2026, 10, 2);
    assert.equal(when(range('2026-11-02', '2026-11-02'), midnight), '1 Nov until 12 AM');
  });
});

test('across a clock change each request counts in one period, by calendar day', () => {
  inZone('America/New_York', () => {
    for (const [day, hoursNow, hoursBefore] of [
      ['2026-03-08', 23, 24],
      ['2026-03-09', 24, 23],
      ['2026-11-01', 25, 24],
      ['2026-11-02', 24, 25]
    ] as const) {
      const now = new Date(2026, 11, 1);
      const span = range(day, day);
      const before = previousRange(span, now);
      assert.equal(hours(spanEnd(span, now) - bucketStarts(span, now)[0]), hoursNow);
      assert.equal(hours(before.until - before.from), hoursBefore);
      assert.equal(before.until, bucketStarts(span, now)[0]);
    }
    // 2:30 AM does not exist on 8 Mar. The earlier part day still ends inside that day.
    const skipped = previousRange(range('2026-03-09', '2026-03-09'), new Date(2026, 2, 9, 2, 30));
    assert.deepEqual(
      [dayOf(skipped.until), hours(skipped.until - skipped.from)],
      ['2026-03-08', 2.5]
    );
  });
});

test('the page shows the earlier total, its partial count and a true zero from the ledger', async () => {
  const now = new Date();
  const today = dayOf(now);
  const span = { from: addDays(today, -3), to: addDays(today, -2) };
  const first = +startOfDay(span.from);
  await write(first, 150);
  // The last moment of the earlier period counts there, and its first moment too.
  await write(first - 1, 60);
  await write(first - 2, null);
  await write(+startOfDay(addDays(today, -5)), 40);
  const note = async () => {
    const report = await tokenReport(span, now);
    return [change(report, report.views[0])?.text, earlierNote(report, report.views[0])];
  };
  const [text, earlier] = await note();
  assert.equal(text, 'Counted tokens up 50% from the previous 2 days');
  assert.match(earlier!, /^100 tokens then \(.+ to .+\), 2 of 3 requests counted$/);
  // The row at the first moment is the oldest. Without it the period is not known in full.
  await mem.db.query('delete from egress where tokens = 40');
  assert.deepEqual(await note(), [
    'Not enough history to compare with the previous 2 days',
    undefined
  ]);
  // A request from before the earlier period, and none inside it: a true zero.
  await mem.db.query('delete from egress where at < $1', [new Date(first).toISOString()]);
  await write(+startOfDay(addDays(today, -6)), 7);
  const [zero, none] = await note();
  assert.equal(zero, 'Up from 0 in the previous 2 days');
  assert.match(none!, /^No requests then \(/);
});

test('a feature, model and provider used only in the earlier period stay in the report', async () => {
  const now = new Date();
  const today = dayOf(now);
  const span = { from: addDays(today, -3), to: addDays(today, -2) };
  const first = +startOfDay(span.from);
  await write(first, 150);
  await write(first - 1, 60);
  await write(first - 2, null);
  await mem.db.query(
    `update egress set to_ai = 'codex', model = 'gone', purpose = 'sort' where at < $1`,
    [new Date(first).toISOString()]
  );
  await write(+startOfDay(addDays(today, -6)), 7);
  const report = await tokenReport(span, now);
  const [all] = report.views;
  const earlier = { tokens: 60, requests: 2, reported: 1 };
  for (const [name, list] of [
    ['gone', all.models.map((m) => ({ ...m, name: m.model }))],
    ['Sorting messages', all.features],
    ['Codex', report.views.slice(1).map((v) => ({ ...v.totals, ...v }))]
  ] as const) {
    const row = list.find((x) => x.name === name)!;
    assert.deepEqual([row.requests, row.tokens], [0, 0], name);
    assert.partialDeepStrictEqual(row.previous, earlier, name);
  }
  // The request before the earlier period counts in neither.
  assert.partialDeepStrictEqual(all.previous, earlier);
  assert.equal(all.totals.tokens, 150);
  const summary = await tokenSummary(span, now);
  assert.deepEqual(
    summary.models.map((m) => m.model),
    ['model-a']
  );
});

test('only real days inside the kept 90 can be chosen', () => {
  const today = '2026-12-31' as Day;
  const first = oldestDay(today);
  assert.equal(first, '2026-10-03');
  for (const [from, to] of [
    [first, today],
    [today, today],
    [addDays(first, -5), first]
  ])
    assert.equal(rangeProblem(from, to, today), undefined, from + ' ' + to);
  for (const [from, to, why] of [
    [null, today, /start day and an end day/],
    ['2026-11-31', today, /start day and an end day/],
    ['2026-12-1', today, /start day and an end day/],
    ["2026-12-01' or 1=1", today, /start day and an end day/],
    ['2026-12-02', '2026-12-01', /must not be after/],
    ['2026-12-02', '2027-01-01', /up to today/],
    [addDays(first, -1), today, /90 days or fewer/],
    ['2025-01-01', '2025-01-02', /keeps 90 days/]
  ] as const)
    assert.match(rangeProblem(from, to, today) ?? '', why);
});

test('chosen days count their first and last moments and nothing outside them', async () => {
  const now = new Date();
  const today = dayOf(now);
  const span = { from: addDays(today, -5), to: addDays(today, -3) };
  const start = +startOfDay(span.from);
  const end = +startOfDay(addDays(span.to, 1));
  await write(end, 1000);
  await write(end - 1, 1);
  await write(start, 20);
  await write(start - 1, 300);
  await write(+startOfDay(addDays(today, -8)), 4000);
  await write(+startOfDay(addDays(today, -8)) - 1, 50000);
  const report = await tokenReport(span, now);
  const [all] = report.views;
  assert.deepEqual([report.period, report.days, report.until], ['custom', span, end]);
  assert.equal(all.totals.tokens, 21);
  assert.deepEqual(
    all.buckets.map((b) => b.tokens),
    [20, 0, 1]
  );
  assert.equal(all.previous.tokens, 4300);
  assert.equal(report.comparison.complete, true);
  const summary = await tokenSummary(span, now);
  assert.deepEqual(summary.totals, all.totals);
  assert.deepEqual(summary.coverage, report.coverage);
});

test('90 days never show a row past the keep window, and never claim a change', async () => {
  const now = new Date();
  const first = bucketStarts('90d', now)[0];
  await write(+now, 5);
  await write(first, 70);
  // Still in the table, because nothing was sent since. Past the window all the same.
  await write(keptSince(now) - HOUR_MS, 900);
  await write(keptSince(now) - 100 * 24 * HOUR_MS, 8000);
  const report = await tokenReport('90d', now);
  const [all] = report.views;
  assert.deepEqual([all.totals.tokens, all.totals.requests], [75, 2]);
  assert.equal(all.buckets.length, 90);
  assert.equal(all.previous.tokens, 0);
  assert.equal(report.comparison.complete, false);
  assert.match(change(report, all)!.text, /^Uuli keeps 90 days, so it can’t compare/);
  assert.equal(report.coverage.first, first);
  assert.equal(coverageNote(report), undefined);

  // Days that start before the window say what is gone.
  const today = dayOf(now);
  const old = { from: addDays(oldestDay(today), -5), to: oldestDay(today) };
  const cut = await tokenReport(old, now);
  assert.equal(cut.views[0].totals.tokens, 70);
  assert.match(coverageNote(cut)!, /^Uuli keeps 90 days of requests\. Usage before .* no longer/);
});

test('a young ledger says where it starts, and earlier days are unknown, not zero', async () => {
  const now = new Date();
  const since = +startOfDay(addDays(dayOf(now), -10)) + HOUR_MS;
  await write(+now, 5);
  await write(since, null);
  const report = await tokenReport('90d', now);
  assert.equal(report.coverage.first, since);
  assert.equal(knownFrom(report), since);
  assert.match(coverageNote(report)!, /^The oldest request Uuli has kept is from .* unknown\.$/);
  // A week is fully inside the ledger.
  assert.equal(coverageNote(await tokenReport('7d', now)), undefined);

  await mem.db.query('delete from egress');
  const empty = await tokenReport('90d', now);
  assert.equal(empty.coverage.first, null);
  assert.equal(coverageNote(empty), undefined);
});

test('both routes take 90 days and chosen days, and refuse the rest', async () => {
  const today = dayOf(new Date());
  const from = addDays(today, -2);
  await write(Date.now() - 1, 12);
  for (const route of [GET, SUMMARY] as ((event: { url: URL }) => Promise<Response>)[]) {
    const get = (query: string) => route({ url: new URL('http://localhost/api/usage?' + query) });
    const ninety = await (await get('period=90d')).json();
    assert.deepEqual([ninety.period, ninety.days.to], ['90d', today]);
    const response = await get(spanQuery({ from, to: today }));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const custom = await response.text();
    assert.ok(!custom.includes('private-path'));
    assert.deepEqual(JSON.parse(custom).days, { from, to: today });
    for (const bad of [
      'period=91d',
      'period=custom',
      `period=custom&from=${from}`,
      `period=custom&from=${today}&to=${from}`,
      `period=custom&from=${from}&to=${addDays(today, 1)}`,
      `period=custom&from=${addDays(today, -90)}&to=${today}`,
      'period=custom&from=2020-02-30&to=2020-03-01'
    ])
      await assert.rejects(get(bad), { status: 400 }, bad);
  }
  // Without a period nothing changed.
  const plain = await GET({ url: new URL('http://localhost/api/usage') } as Parameters<
    typeof GET
  >[0]);
  assert.equal((await plain.json()).period, '7d');
});

test('a span reads as words, and a report knows its own', () => {
  const now = new Date(2026, 11, 31);
  assert.equal(spanWords('90d', now), 'in the last 90 days');
  assert.equal(spanWords(range('2026-11-03', '2026-11-03'), now), 'on 3 Nov');
  assert.equal(spanWords(range('2026-11-01', '2026-11-10'), now), 'from 1 Nov to 10 Nov');
  const days = range('2026-11-01', '2026-11-10');
  assert.equal(spanKey(spanOf({ period: 'custom', days })!), '2026-11-01..2026-11-10');
  assert.equal(spanOf({ period: '90d', days }), '90d');
  assert.deepEqual(
    [
      hourly({ period: '24h', days: null }),
      hourly({ period: 'custom', days: range('2026-11-01', '2026-11-01') }),
      hourly({ period: 'custom', days })
    ],
    [true, true, false]
  );
});

test('the box that scrolls the periods leaves room for the whole focus ring', () => {
  // There is no browser here: this adds up the ring (app.css) and the box's own inset.
  const read = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
  const ring = /focus-visible \{\s*outline: (\d+)px [^;]+;\s*outline-offset: (\d+)px;/.exec(
    read('app.css')
  )!;
  const reach = Number(ring[1]) + Number(ring[2]);
  const box = /<div class="([^"]*overflow-x-auto[^"]*)">\s*<Segmented\s+label="Time period"/.exec(
    read('routes/(app)/usage/+page.svelte')
  )![1];
  const px = (name: string) =>
    4 * Number(new RegExp(`(?:^| )${name}-([\\d.]+)(?: |$)`).exec(box)?.[1] ?? 0);
  assert.ok(px('p') >= reach, 'padding for the ring');
  assert.ok(px('scroll-px') >= reach, 'and when the chosen period is scrolled into view');
  assert.equal(px('-m'), px('p'), 'the control stays where it was');
});

test('a popover pick reaches a Usage page open in a second window, even the same period again', () => {
  // As in a browser: a window sees another's writes one at a time, in order, each just before its
  // event. A write that changes nothing sends no event, and the writer hears none of its own.
  type Write = [key: string, value: string];
  const makeWindow = () => ({
    disk: new Map<string, string>(),
    inbox: [] as Write[],
    events: new EventTarget()
  });
  const first = makeWindow();
  const second = makeWindow();
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const use = (own: typeof first, other: typeof first) =>
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => own.disk.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (own.disk.get(k) === v) return;
          own.disk.set(k, v);
          other.inbox.push([k, v]);
        }
      },
      configurable: true
    });
  const deliver = (to: typeof first, other: typeof first) => {
    use(to, other);
    for (let next = to.inbox.shift(); next; next = to.inbox.shift()) {
      const [key, newValue] = next;
      to.disk.set(key, newValue);
      to.events.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
    }
  };
  const today = dayOf(new Date());
  try {
    for (const own of ['90d', { from: addDays(today, -3), to: today }] as const)
      for (const pick of ['24h', '7d'] as const) {
        // Usage is open in the second window, on its own span over the shared 24h.
        use(second, first);
        saveSpan('24h');
        saveSpan(own);
        deliver(first, second);
        let shown = savedSpan(today);
        const seen: string[] = [];
        const stop = followPeriod((next) => {
          seen.push(next);
          shown = next;
        }, second.events);
        assert.deepEqual(shown, own);

        use(first, second);
        popup.savePreference(popup.PERIOD_KEY, pick);
        deliver(second, first);
        assert.equal(shown, pick, 'the second window follows');
        assert.ok(
          seen.every((p) => p === pick),
          'and never shows the period before it'
        );
        assert.equal(savedSpan(today), pick);

        // Nothing comes back to undo the pick.
        assert.deepEqual(first.inbox, []);
        use(first, second);
        assert.equal(savedSpan(today), pick);

        // 90 days or chosen days picked in the first window stay its own.
        seen.length = 0;
        saveSpan(own);
        deliver(second, first);
        assert.deepEqual(seen, []);
        stop();
      }
  } finally {
    if (was) Object.defineProperty(globalThis, 'localStorage', was);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('90 days and chosen days stay on the page, and a newer popover pick wins', () => {
  const held = new Map<string, string>();
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => held.set(k, v)
    },
    configurable: true
  });
  const today = '2026-12-31' as Day;
  try {
    assert.equal(savedSpan(today), '24h');
    savePeriod('7d');
    for (const span of ['90d', range('2026-12-01', '2026-12-10')] as const) {
      saveSpan(span);
      assert.deepEqual(savedSpan(today), span);
      // The popover still has its own three.
      assert.equal(held.get(PERIOD_KEY), '7d');
      assert.equal(popup.savedPeriod(), '7d');
    }
    // Days too old to report fall back to the shared period.
    assert.equal(savedSpan('2027-06-01' as Day), '7d');
    saveSpan('90d');
    saveSpan('30d');
    assert.deepEqual([savedSpan(today), savedPeriod()], ['30d', '30d']);
    // Only the popover writes here, as when the page is closed. Going back to the period the page's
    // own choice was made over, or picking it again, must not bring that choice back.
    for (const span of ['90d', range('2026-12-01', '2026-12-10')] as const)
      for (const picks of [['7d'], ['7d', '24h'], ['24h']] as const) {
        saveSpan('24h');
        saveSpan(span);
        popup.savePreference(popup.TAB_KEY, 'tokens');
        assert.deepEqual(savedSpan(today), span, 'the popover’s tab is not a period');
        for (const pick of picks) {
          popup.savePreference(popup.PERIOD_KEY, pick);
          assert.deepEqual([savedSpan(today), popup.savedPeriod()], [pick, pick]);
        }
      }
    savePeriod('30d');
    for (const broken of ['', '{', '7', '"12y"', '{}', '{"from":"2026-12-01"}']) {
      held.set(SPAN_KEY, broken);
      assert.equal(savedSpan(today), '30d', broken);
    }
  } finally {
    if (was) Object.defineProperty(globalThis, 'localStorage', was);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
