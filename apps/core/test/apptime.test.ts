import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  EVERYTHING,
  periodBetween,
  type Period,
  type PeriodAsked
} from '../src/lib/server/apptime/period.ts';
import {
  APP_TIME_LIMITS,
  appTimeLinesOf,
  describeAppTime as describeLines,
  merge,
  moves,
  timeline
} from '../src/lib/server/apptime/context.ts';
import { appKind } from '../src/lib/server/apptime/kinds.ts';
import { useThrowawayHome } from './home.ts';

/** The block as text, as the MCP server's `app_time` gives it. */
const describeAppTime = (...args: Parameters<typeof describeLines>) =>
  appTimeLinesOf(describeLines(...args)).join('\n');

const dir = useThrowawayHome('apptime');
// No real home is read: Screen Time comes from each test's own reader.
process.env.UULI_SCAN_HOME = join(dir, 'home');

// Tuesday 24 November 2026, 3 pm, local time.
const NOW = new Date(2026, 10, 24, 15, 0, 0, 0);
const day = (m: number, d: number) => new Date(2026, m, d);
const at = (d: number, h: number, min = 0) => new Date(2026, 10, d, h, min).getTime();

/** The period typed days name, as the app_time tool reads them, said as `label`. */
function period(asked: PeriodAsked, label: string): Period {
  const p = periodBetween(asked, NOW);
  if (typeof p === 'string') throw new Error(p);
  return { ...p, label };
}
const YESTERDAY = period({ from: '2026-11-23' }, 'yesterday');
const THIS_WEEK = period({ from: '2026-11-23', to: '2026-11-24' }, 'this week');
const TODAY = period({ from: '2026-11-24' }, 'today');
const LAST_30 = period({ from: '2026-10-26', to: '2026-11-24' }, 'the last 30 days');

test('appKind names editors, terminals, browsers and chat', () => {
  assert.equal(appKind('Warp'), 'terminal');
  assert.equal(appKind('Cursor'), 'editor');
  assert.equal(appKind('Microsoft Edge'), 'browser');
  assert.equal(appKind('Slack'), 'chat');
  assert.equal(appKind('Some Tool', 'developer-tools'), 'developer tool');
  assert.equal(appKind('Some Tool'), 'other');
});

const DAY = [
  { app: 'Warp', start: at(23, 9), end: at(23, 9, 30) },
  { app: 'Slack', start: at(23, 9, 30), end: at(23, 9, 30) + 30_000 },
  { app: 'Warp', start: at(23, 9, 30) + 30_000, end: at(23, 10) },
  { app: 'Microsoft Edge', start: at(23, 10), end: at(23, 10, 20) },
  // Lunch: away from 10:20 to 11:00.
  { app: 'Warp', start: at(23, 11), end: at(23, 11, 45) }
];

test('moves counts switches and the moves made most, never across time away', () => {
  const m = moves(merge(DAY));
  assert.equal(m.switches, 3);
  assert.deepEqual(m.top[0], ['Warp → Slack', 1]);
  assert.ok(!m.top.some(([k]) => k === 'Microsoft Edge → Warp'));
});

test('merge joins stretches of one app that are back to back', () => {
  const m = merge([
    { app: 'Warp', start: 0, end: 60_000 },
    { app: 'Warp', start: 70_000, end: 120_000 },
    { app: 'Slack', start: 120_000, end: 180_000 }
  ]);
  assert.deepEqual(
    m.map((s) => [s.app, s.end - s.start]),
    [
      ['Warp', 120_000],
      ['Slack', 60_000]
    ]
  );
});

test('the timeline keeps the order and folds runs of short stretches into hops', () => {
  const lines = timeline(merge(DAY));
  assert.equal(lines[0], '  09:00 Warp 30m → Slack under a minute → Warp 30m');
  const hops = timeline(
    merge([
      { app: 'Warp', start: at(23, 9), end: at(23, 9, 10) },
      { app: 'Slack', start: at(23, 9, 10), end: at(23, 9, 10) + 20_000 },
      { app: 'Messages', start: at(23, 9, 10) + 20_000, end: at(23, 9, 10) + 40_000 },
      { app: 'Warp', start: at(23, 9, 10) + 40_000, end: at(23, 9, 30) }
    ])
  );
  assert.match(hops[0], /Warp 10m → 2 quick hops \(Slack, Messages\) → Warp/);
});

test('one day reads as totals, kinds, moves, time away and the order', () => {
  const text = describeAppTime(
    YESTERDAY,
    DAY,
    (app) => appKind(app),
    'Uuli has app time from Mon Nov 2.',
    NOW
  );
  assert.match(text, /App time, yesterday/);
  assert.match(text, /In front 2h 05m in all, first at 09:00, last until 11:45; 3 switches/);
  assert.match(text, /Warp \(terminal\) 1h 45m/);
  assert.match(text, /By kind: terminal 1h 45m, browser 20m, chat under a minute/);
  assert.match(text, /Away \(nothing in front for 15 minutes or more\): 10:20 to 11:00/);
  assert.match(text, /09:00 Warp 30m → Slack/);
  assert.match(text, /Moves made most: Warp → Slack once/);
  assert.match(text, /Uuli has app time from Mon Nov 2\./);
});

test('the coverage line comes second, the limits line right after the totals and By app right after it', () => {
  const coverage = 'Uuli has app time from Mon Nov 2.';
  // Each period with the line before the limits (the totals, or with no app time the None line)
  // and the line after them (each app's time, or nothing).
  for (const [p, spans, before, after] of [
    [YESTERDAY, DAY, /^- In front /, /^- By app: /],
    [THIS_WEEK, DAY, /^- 1 day with app time\. /, /^- By app \(in all, /],
    [TODAY, [], /^- None\. /, /^$/]
  ] as const) {
    const lines = describeAppTime(p, [...spans], (app) => appKind(app), coverage, NOW).split('\n');
    assert.match(lines[0], /^App time, /);
    assert.match(lines[1], /^- (None\. )?Uuli has app time from Mon Nov 2\.$/);
    const limits = lines.indexOf(`- ${APP_TIME_LIMITS}`);
    assert.match(lines[limits - 1] ?? '', before, p.label);
    assert.match(lines[limits + 1] ?? '', after, p.label);
    assert.equal(lines.filter((l) => l.includes(coverage)).length, 1, 'said once');
    assert.equal(lines.filter((l) => l.includes(APP_TIME_LIMITS)).length, 1, 'said once');
    assert.ok(lines.filter((l) => l.startsWith('- By app')).length <= 1, 'said once');
  }
});

test("the block's summary is the heading, the coverage, the totals, the limits and By app, or the None line and the limits", () => {
  const coverage = 'Uuli has app time from Mon Nov 2.';
  const opening = (p: Period, spans: typeof DAY) =>
    describeLines(p, [...spans], (app) => appKind(app), coverage, NOW).summary;
  assert.deepEqual(opening(YESTERDAY, DAY), [
    'App time, yesterday (23 Nov to 23 Nov):',
    `- ${coverage}`,
    '- In front 2h 05m in all, first at 09:00, last until 11:45; 3 switches between apps.',
    `- ${APP_TIME_LIMITS}`,
    '- By app: Warp (terminal) 1h 45m, Microsoft Edge (browser) 20m, Slack (chat) under a minute.'
  ]);
  const week = opening(THIS_WEEK, DAY);
  assert.match(week[0], /^App time, this week /);
  assert.equal(week[1], `- ${coverage}`);
  assert.match(week[2], /^- 1 day with app time\. In front 2h 05m a day on average/);
  assert.equal(week[3], `- ${APP_TIME_LIMITS}`);
  assert.match(week[4], /^- By app \(in all, then a day on average\): Warp \(terminal\) 1h 45m, /);
  assert.deepEqual(opening(TODAY, []), [
    'App time, today (24 Nov to 24 Nov):',
    `- None. ${coverage}`,
    `- ${APP_TIME_LIMITS}`
  ]);
});

test('repeating days keep only those weekdays and give a day on average', () => {
  const spans = [
    // Monday the 16th and the 23rd, Tuesday the 17th.
    { app: 'Warp', start: at(16, 9), end: at(16, 11) },
    { app: 'Slack', start: at(17, 9), end: at(17, 17) },
    { app: 'Warp', start: at(23, 9), end: at(23, 13) }
  ];
  const text = describeAppTime(
    period(
      { from: '2026-11-11', to: '2026-11-24', weekdays: [1] },
      'Mondays over the last 2 weeks'
    ),
    spans,
    (app) => appKind(app),
    'coverage',
    NOW
  );
  assert.match(text, /2 days with app time\. In front 3h 00m a day on average \(6h 00m in all\)/);
  assert.match(text, /Warp \(terminal\) 6h 00m, 3h 00m a day/);
  assert.ok(!text.includes('Slack'));
  assert.match(text, /23 Nov, the latest of these days, in order/);
});

test('a period with no app time says so with what Uuli has', () => {
  const text = describeAppTime(TODAY, [], (a) => a, 'Uuli has app time from Mon Nov 2.', NOW);
  assert.match(text, /- None\. Uuli has app time from Mon Nov 2\./);
});

test('history rows stop where the watcher started and leave out time away and dropped apps', async () => {
  const { historyRows } = await import('../src/lib/server/apptime/history.ts');
  const rows = historyRows(
    [
      { bundleId: 'dev.warp.Warp-Stable', start: at(19, 9), end: at(19, 10) },
      { bundleId: 'com.apple.loginwindow', start: at(19, 10), end: at(19, 11) },
      { bundleId: 'com.secret.App', start: at(19, 11), end: at(19, 12) },
      { bundleId: 'dev.warp.Warp-Stable', start: at(19, 12), end: at(19, 14) },
      { bundleId: 'dev.warp.Warp-Stable', start: at(19, 14), end: at(19, 15) }
    ],
    at(19, 13),
    (id) => (id.startsWith('dev.warp') ? 'Warp' : id === 'com.secret.App' ? 'Secret' : id),
    (app) => app !== 'Secret'
  );
  assert.deepEqual(
    rows.map((r) => [r.app, (r.end - r.start) / 3_600_000]),
    [
      ['Warp', 1],
      ['Warp', 1]
    ]
  );
});

test('app spans join the kept history with what the watcher noted, without time away', async () => {
  const { memory } = await import('@uuli/memory');
  const { appSpans } = await import('../src/lib/server/apptime/history.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into app_history (id, start_at, end_at, bundle, app) values
     ('a', $1, $2, 'dev.warp.Warp-Stable', 'Warp')`,
    [new Date(at(18, 9)).toISOString(), new Date(at(18, 10)).toISOString()]
  );
  await db.query(
    `insert into moments (id, at, source, app, kind, title, minutes) values
     ('f1', $1, 'apps', 'Microsoft Edge', 'focus', 'Microsoft Edge', 30),
     ('f2', $2, 'apps', 'loginwindow', 'focus', 'loginwindow', 400),
     ('f3', $3, 'apps', '‎WhatsApp', 'focus', 'WhatsApp', 5)`,
    [
      new Date(at(20, 9)).toISOString(),
      new Date(at(20, 10)).toISOString(),
      new Date(at(20, 17)).toISOString()
    ]
  );
  const { spans, since } = await appSpans(new Date(at(18, 0)), new Date(at(21, 0)), NOW);
  assert.deepEqual(
    spans.map((s) => [s.app, (s.end - s.start) / 60_000]),
    [
      ['Warp', 60],
      ['Microsoft Edge', 30],
      ['WhatsApp', 5]
    ]
  );
  assert.equal(since?.getTime(), at(18, 9));
  const cut = await appSpans(new Date(at(18, 9, 30)), new Date(at(18, 12)), NOW);
  assert.deepEqual(
    cut.spans.map((s) => [s.app, (s.end - s.start) / 60_000]),
    [['Warp', 30]]
  );
});

test('a stretch the watcher saw is cut to the times Screen Time saw use, never lengthened', async () => {
  const { activeIntervals, clipToUse } = await import('../src/lib/server/apptime/history.ts');
  const use = activeIntervals([
    { bundleId: 'dev.warp.Warp-Stable', start: at(23, 1), end: at(23, 2) },
    { bundleId: 'com.microsoft.edgemac', start: at(23, 2), end: at(23, 3) },
    { bundleId: 'com.apple.loginwindow', start: at(23, 3), end: at(23, 8) },
    { bundleId: 'dev.warp.Warp-Stable', start: at(23, 9), end: at(23, 9, 30) }
  ]);
  assert.deepEqual(use?.intervals, [
    [at(23, 1), at(23, 3)],
    [at(23, 9), at(23, 9, 30)]
  ]);
  // Warp "in front" from 2 am to 10 am: in use only 2 to 3 and 9 to 9:30.
  const cut = clipToUse({ app: 'Warp', start: at(23, 2), end: at(23, 10) }, use);
  assert.deepEqual(
    cut.map((s) => [s.start, s.end]),
    [
      [at(23, 2), at(23, 3)],
      [at(23, 9), at(23, 9, 30)]
    ]
  );
  // Before Screen Time's record starts there is nothing to check against.
  const early = { app: 'Warp', start: at(22, 9), end: at(22, 10) };
  assert.deepEqual(clipToUse(early, use), [early]);
  assert.deepEqual(clipToUse(early, null), [early]);
});

test('an app with no bundle is named by its file name, never its path', async () => {
  const { appName } = await import('../src/lib/server/apptime/history.ts');
  const names = new Map([['com.apple.mobilesms', 'Messages']]);
  assert.equal(appName('/Users/someone/code/target/debug/uuli', names), 'uuli');
  assert.equal(appName('com.apple.MobileSMS', names), 'Messages');
  assert.equal(appName('dev.warp.Warp-Stable', names), 'Warp-Stable');
});

test('a late night counts on the day it happened', async () => {
  const { splitAtMidnight } = await import('../src/lib/server/apptime/context.ts');
  const parts = splitAtMidnight([{ app: 'Warp', start: at(22, 23), end: at(23, 1) }]);
  assert.deepEqual(
    parts.map((s) => [new Date(s.start).getDate(), (s.end - s.start) / 3_600_000]),
    [
      [22, 1],
      [23, 1]
    ]
  );
});

test('the waking day starts after its longest break, so a late night ends the evening before', async () => {
  const { wakingBounds } = await import('../src/lib/server/apptime/context.ts');
  // On the 23rd: the tail of the night before until 1 am, then 9 am to 11 pm.
  const b = wakingBounds([
    { app: 'Warp', start: at(23, 0), end: at(23, 1) },
    { app: 'Warp', start: at(23, 9), end: at(23, 23) }
  ]);
  assert.deepEqual(b, { first: 9 * 60, last: 60 });
});

test('a day with its longest break across midnight starts in the morning and ends at night', async () => {
  const { wakingBounds } = await import('../src/lib/server/apptime/context.ts');
  const b = wakingBounds([
    { app: 'Warp', start: at(23, 8), end: at(23, 12) },
    { app: 'Warp', start: at(23, 13), end: at(23, 22, 30) }
  ]);
  assert.deepEqual(b, { first: 8 * 60, last: 22 * 60 + 30 });
});

test('the block says app time counts only the app in front and where it shows on screen', async () => {
  const { appTimeFor } = await import('../src/lib/server/apptime/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { SYSTEM } = await import('../src/lib/server/ask.ts');
  const text = await appTimeFor(THIS_WEEK, await openGate('mcp:app_time'), NOW);
  assert.ok(APP_TIME_LIMITS && text.includes(APP_TIME_LIMITS), text);
  assert.match(SYSTEM, /counts only the app in front/);
});

test('everything starts on the first day Uuli has app time, with nothing missing before it', async () => {
  const { appTimeFor } = await import('../src/lib/server/apptime/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const text = await appTimeFor(
    period({ everything: true }, EVERYTHING),
    await openGate('mcp:app_time'),
    NOW
  );
  // The earliest stretch the tests above keep is on Wednesday 18 November.
  assert.match(text, /^App time, everything Uuli has \(18 Nov to 24 Nov\):/);
  assert.doesNotMatch(text, /Nothing before/);
});

test('a typical day is the fourteen days before today, never today so far', async () => {
  const { typicalDay } = await import('../src/lib/server/apptime/context.ts');
  const p = typicalDay(new Date(2026, 10, 25, 10, 0));
  assert.deepEqual([p.from, p.to], [day(10, 11), day(10, 25)]);
});

test('the copied record stops at the earliest of the watcher start and its first note', async () => {
  const { historyCutoff } = await import('../src/lib/server/apptime/history.ts');
  assert.equal(historyCutoff(at(20, 12), at(20, 9), NOW.getTime()), at(20, 9));
  assert.equal(historyCutoff(at(19, 8), at(20, 9), NOW.getTime()), at(19, 8));
  assert.equal(historyCutoff(null, null, NOW.getTime()), NOW.getTime());
});

// The rows below copy Screen Time with the Full Disk Access switch on, and put the memory back.
async function withFullDisk() {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  await mem.setSetting('access', {
    sources: {},
    folders: [],
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: true }
  });
  return mem;
}
const copied = async (where = 'true') => {
  const { memory } = await import('@uuli/memory');
  const r = await (
    await memory()
  ).db.query<{ n: number }>(`select count(*)::int as n from app_history where ${where}`);
  return r.rows[0].n;
};
const tidy = async () => {
  const mem = await withFullDisk();
  await mem.db.query(`delete from app_history where id <> 'a'`);
  await mem.db.query(`delete from moments where id like 'g3-%'`);
  await mem.setSetting('access', null);
};

test(
  'Linux app time explains sample gaps without recommending Mac permissions',
  { skip: process.platform !== 'linux' },
  async () => {
    const { importAppHistory } = await import('../src/lib/server/apptime/history.ts');
    const { appTimeFor } = await import('../src/lib/server/apptime/context.ts');
    const { openGate } = await import('../src/lib/server/gate/index.ts');
    await withFullDisk();
    const before = await copied();
    try {
      assert.equal(await importAppHistory(NOW, { force: true }), 'unavailable');
      const text = await appTimeFor(THIS_WEEK, await openGate('chat'), NOW);
      assert.match(text, /Linux.*app in front/);
      assert.doesNotMatch(text, /Screen Time|Full Disk Access|Mac/);
      assert.equal(await copied(), before);
    } finally {
      await tidy();
    }
  }
);

test('with Screen Time off on this Mac, nothing is copied and app time says so', async () => {
  const { importAppHistory } = await import('../src/lib/server/apptime/history.ts');
  const { appTimeFor } = await import('../src/lib/server/apptime/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  await withFullDisk();
  const before = await copied();
  try {
    await importAppHistory(NOW, {
      force: true,
      read: async () => ({ ok: false, reason: 'missing' })
    });
    const text = await appTimeFor(THIS_WEEK, await openGate('chat'), NOW);
    assert.match(text, /Screen Time is off on this Mac/);
    assert.equal(await copied(), before);
  } finally {
    await tidy();
  }
});

test('a Screen Time record Uuli could not read is named as unread, never as Full Disk Access off', async () => {
  const { importAppHistory } = await import('../src/lib/server/apptime/history.ts');
  const { appTimeFor } = await import('../src/lib/server/apptime/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  await withFullDisk();
  const before = await copied();
  try {
    const state = await importAppHistory(NOW, {
      force: true,
      read: async () => ({ ok: false, reason: 'other' })
    });
    assert.equal(state, 'unreadable');
    const text = await appTimeFor(THIS_WEEK, await openGate('chat'), NOW);
    assert.match(text, /Uuli could not read macOS Screen Time/);
    assert.doesNotMatch(text, /Full Disk Access/);
    assert.equal(await copied(), before);
  } finally {
    await tidy();
  }
});

test('a second copy with an earlier cutoff leaves no copied row at or after it', async () => {
  const { importAppHistory } = await import('../src/lib/server/apptime/history.ts');
  const mem = await withFullDisk();
  // A copy made when the cutoff was later kept a row on the 21st. The watcher's first note, on
  // the 20th at 9 (the focus moments above), is the cutoff now.
  await mem.db.query(
    `insert into app_history (id, start_at, end_at, bundle, app) values
     ('later', $1, $2, 'com.tinyspeck.slackmacgap', 'Slack')`,
    [new Date(at(21, 9)).toISOString(), new Date(at(21, 10)).toISOString()]
  );
  try {
    await importAppHistory(NOW, {
      force: true,
      read: async () => ({
        ok: true,
        value: [
          { bundleId: 'dev.warp.Warp-Stable', start: at(19, 8), end: at(19, 9) },
          { bundleId: 'com.tinyspeck.slackmacgap', start: at(21, 9), end: at(21, 10) }
        ]
      })
    });
    const cutoff = new Date(at(20, 9)).toISOString();
    assert.equal(await copied(`start_at >= '${cutoff}'`), 0);
    assert.equal(await copied(`start_at = '${new Date(at(19, 8)).toISOString()}'`), 1);
  } finally {
    await tidy();
  }
});

/** Slack in front for two hours over two days, from what the watcher noted. */
async function slackNoted() {
  const mem = await withFullDisk();
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, minutes) values
     ('g3-s1', $1, 'apps', 'Slack', 'focus', 'Slack', 90),
     ('g3-s2', $2, 'apps', 'Slack', 'focus', 'Slack', 30)`,
    [new Date(at(23, 10)).toISOString(), new Date(at(22, 14)).toISOString()]
  );
}

test('the reveal and a chat give the same minutes for one app over thirty days', async () => {
  const { importAppHistory } = await import('../src/lib/server/apptime/history.ts');
  const { appTimeFor, revealAppTime } = await import('../src/lib/server/apptime/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { summarize } = await import('../src/lib/server/think.ts');
  await slackNoted();
  try {
    const read = async () => ({ ok: true as const, value: [] });
    await importAppHistory(NOW, { force: true, read });
    const chat = await appTimeFor(LAST_30, await openGate('chat'), NOW);
    const minutes = /Slack \([^)]*\) ([^,]+),/.exec(chat)?.[1];
    assert.equal(minutes, '2h 00m', chat);
    const summary = summarize({
      items: [],
      entities: [],
      withheld: [],
      credential: null,
      firstName: null,
      topics: [],
      appTime: await revealAppTime(await openGate('reveal'), NOW)
    });
    assert.ok(
      summary.split('\n').includes(`- Slack: ${minutes}, most at 10:00, on 2 days`),
      summary
    );
  } finally {
    await tidy();
  }
});

test('a question for each month gets one line per calendar month from the first day of app time', async () => {
  const { appTimeFor } = await import('../src/lib/server/apptime/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const mem = await withFullDisk();
  // App time from Saturday 24 October.
  await mem.db.query(
    `insert into app_history (id, start_at, end_at, bundle, app) values
     ('october', $1, $2, 'dev.warp.Warp-Stable', 'Warp')`,
    [new Date(2026, 9, 24, 10).toISOString(), new Date(2026, 9, 24, 11).toISOString()]
  );
  try {
    const text = await appTimeFor(
      period({ everything: true, byMonth: true }, EVERYTHING),
      await openGate('chat'),
      NOW
    );
    assert.ok(text.includes('(24 Oct to 31 Oct)'), text);
    assert.ok(text.includes('(1 Nov to 24 Nov)'), text);
  } finally {
    await tidy();
  }
});

test('repeated Screen Time refreshes keep unchanged intervals in place', async () => {
  const { importAppHistory } = await import('../src/lib/server/apptime/history.ts');
  const mem = await withFullDisk();
  const spans = Array.from({ length: 850 }, (_, i) => ({
    bundleId: 'dev.warp.Warp-Stable',
    start: at(19, 8) + i * 2000,
    end: at(19, 8) + i * 2000 + 1000
  }));
  const refresh = () =>
    importAppHistory(NOW, { force: true, read: async () => ({ ok: true, value: spans }) });
  const stats = async () =>
    (
      await mem.db.query(
        "select count(*)::int n, count(distinct xmin::text)::int versions, max(xmin::text) latest, pg_total_relation_size('app_history') bytes from app_history where id like 'dev.warp.Warp-Stable:%'"
      )
    ).rows[0];
  try {
    await refresh();
    const before = await stats();
    assert.equal(before.n, 850);
    for (let i = 0; i < 12; i++) await refresh();
    assert.deepEqual(await stats(), before);
    spans.pop();
    spans[5].end += 250;
    await refresh();
    assert.equal((await stats()).n, 849);
    assert.equal(await copied("end_at = '" + new Date(spans[5].end).toISOString() + "'"), 1);
  } finally {
    await tidy();
  }
});
