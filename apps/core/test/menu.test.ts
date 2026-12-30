// The menu bar's lines: the menu route says the order in at most three short lines that a title
// cannot forge or reorder, on the user day that runs to 4 AM, and the calendar match never pairs a
// plan with a cancelled event. Then the Mac notifications the shell asks for beside the menu: off
// until turned on, only promises the order marks due soon, at most the daily cap, none in
// protected time, silent, and never someone else's words or a held line. The routes read the
// clock, so each row pins it. Every item is invented.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import type { AccessChoice, DeepChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('menu', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { MENU_LINE, NOW_LINE } = await import('#lib/keepers/views.ts');
const { HIDDEN_MARK } = await import('#lib/server/organize/plan.ts');
const { eventsFor } = await import('#lib/server/truth/linked-event.ts');
const menu = await import('../src/routes/api/menu/+server.ts');
const notifyRoute = await import('../src/routes/api/notify/+server.ts');
const { NOTICE_LINE, noticesDue, setNoticesChoice } = await import('#lib/server/notify.ts');
const { orderList } = await import('#lib/server/order/index.ts');
const { addCare } = await import('#lib/server/cares/store.ts');
const { saveState } = await import('#lib/server/watch/state.ts');
const { SORT_STALL_MS, trackRequest } = await import('#lib/server/ai/health.ts');

const HOUR = 3_600_000;
/** A Tuesday afternoon, outside any time the user protects. */
const NOW = new Date(2026, 10, 24, 14, 0);

// Every read that fills the list is on, so the menu may say nothing needs the user: the watcher
// noting the day, Messages and the calendar switched on, and Full Disk Access opening Screen
// Time's database in the home read.
const SCREEN_TIME = join(dir, 'login', 'Library/Application Support/Knowledge/knowledgeC.db');
const DEEP: DeepChoice = {
  documents: false,
  searches: false,
  aiPrompts: false,
  fullDisk: true,
  messages: true,
  calendar: true
};
const ALL_ON: AccessChoice = { sources: {}, folders: [], deep: DEEP };
const NOTING = { on: true, pausedUntil: null, aiSort: false };

// Memory opens on the real clock; every read after it is at a pinned time.
before(async () => {
  mkdirSync(join(SCREEN_TIME, '..'), { recursive: true });
  writeFileSync(SCREEN_TIME, '');
  process.env.UULI_SCAN_HOME = process.env.HOME;
  await (await memory()).setSetting('access', ALL_ON);
  await saveState(NOTING);
  mock.timers.enable({ apis: ['Date'], now: NOW });
});
// Runs after the home's own hook, so memory closes while the clock is still pinned.
after(() => {
  mock.timers.reset();
  delete process.env.UULI_SCAN_HOME;
});

/** An open item; `to` makes it a promise in the user's own words to that person. */
const keeper = async (
  id: string,
  kind: string,
  title: string,
  due: Date,
  opts: { about?: object; to?: string } = {}
) =>
  (await memory()).db.query(
    `insert into keepers (id, kind, title, who, title_by, due, about, found)
     values ($1, $2, $3, $4, $5, $6, $7, now())`,
    [
      id,
      kind,
      title,
      opts.to ?? null,
      opts.to ? 'you' : 'them',
      due.toISOString(),
      opts.about ? JSON.stringify(opts.about) : null
    ]
  );

/** What the menu shows, and the response it came in. */
async function menuNow() {
  const res = await menu.GET();
  return { res, text: await res.text() };
}

test('with nothing open the menu says nothing needs you', async () => {
  const { res, text } = await menuNow();
  assert.equal(text, NOW_LINE.nothing);
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
});

test('the menu says nothing needs you only while the watcher is noting and every read that fills the list is on, as Home does', async (t) => {
  const mem = await memory();
  const last = async () => (await menuNow()).text.split('\n').at(-1);
  const unseen = "Uuli can't see everything yet. Open Home to see why.";
  t.after(async () => {
    writeFileSync(SCREEN_TIME, '');
    await mem.setSetting('access', ALL_ON);
    await saveState(NOTING);
  });
  assert.equal(await last(), NOW_LINE.nothing);
  // The watcher off, or on a breather, fills nothing, so the menu cannot know either.
  await saveState({ ...NOTING, on: false });
  assert.equal(await last(), unseen, 'the watcher off');
  await saveState({ ...NOTING, pausedUntil: new Date(NOW.getTime() + HOUR).toISOString() });
  assert.equal(await last(), unseen, 'the watcher on a breather');
  await saveState(NOTING);
  assert.equal(await last(), NOW_LINE.nothing, 'the breather over');
  // Messages or the calendar off, or Full Disk Access gone, and the menu cannot know.
  await mem.setSetting('access', { ...ALL_ON, deep: { ...DEEP, messages: false } });
  assert.equal(await last(), unseen);
  await mem.setSetting('access', { ...ALL_ON, deep: { ...DEEP, calendar: false } });
  assert.equal(await last(), unseen);
  await mem.setSetting('access', ALL_ON);
  rmSync(SCREEN_TIME);
  assert.equal(await last(), unseen);
});

test('the menu lines come from the order in at most three short lines a title cannot forge', async () => {
  const now = Date.now();
  // An overdue promise to a person: the order marks it Slipping, so its line comes first.
  await keeper('k-halden', 'promise', 'Halden deck\u202E', new Date(now - 5 * HOUR), {
    to: 'Sam'
  });
  // Overdue too, and read as high stakes, so the order puts it first in Now.
  await keeper('k-rent', 'promise', 'Pay rent\nSecond line', new Date(now - HOUR), {
    about: {
      job: 'Pay rent',
      needs: [],
      deadline: null,
      stakes: 'high',
      touches: [],
      score: 50,
      by: 'rules'
    }
  });
  const mem = await memory();
  const rows = async () => [
    (await mem.db.query(`select * from keepers order by id`)).rows,
    await mem.notes(new Date(now))
  ];
  const held = await rows();

  const { res, text } = await menuNow();

  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(res.headers.get('content-length'), String(Buffer.byteLength(text)));
  const lines = text.split('\n');
  // The overdue line, then Home's Now line: the title's line break added no third line.
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `1 promise overdue: Halden deck${HIDDEN_MARK}`);
  assert.equal(lines[1], `2 things need you now: Pay rent${HIDDEN_MARK}Second line`);
  for (const line of lines) {
    assert.ok(Array.from(line).length <= 48, `at most 48 characters: ${line}`);
    assert.doesNotMatch(line, /[\r\u2028\u2029\u202E]/u);
  }
  // No write: the list and the notes are as they were.
  assert.deepEqual(await rows(), held);
});

test('Ask me tomorrow takes an item out of Now until its time, in the menu bar too', async () => {
  // The two promises the test before left: Pay rent led Now, Halden deck followed.
  const db = (await memory()).db;
  const rest = (until: Date | null) =>
    db.query(`update keepers set quiet_until = $2 where id = $1`, ['k-rent', until]);
  await rest(new Date(Date.now() + 12 * HOUR));
  try {
    const lines = (await menuNow()).text.split('\n');
    assert.equal(lines.at(-1), `1 ${NOW_LINE.needs(1)}: Halden deck${HIDDEN_MARK}`);
    await rest(new Date(Date.now() - HOUR));
    assert.match((await menuNow()).text, /2 things need you now: Pay rent/);
  } finally {
    await rest(null);
  }
});

test('at 2 AM a promise due yesterday by the date is overdue, as the calendar reads it', async () => {
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  await db.query(
    `insert into keepers (id, kind, title, who, title_by, due_day, committed, found)
     values ('k-tide', 'promise', 'Send Sam the tide charts', 'Sam', 'you', '2026-11-24', true, now())`
  );
  // Wednesday 2 AM: Tuesday was yesterday.
  mock.timers.setTime(new Date(2026, 10, 25, 2).getTime());
  try {
    assert.deepEqual((await menuNow()).text.split('\n'), [
      MENU_LINE.overdue(1, 'Send Sam the tide charts'),
      `1 ${NOW_LINE.needs(1)}: Send Sam the tide charts`
    ]);
  } finally {
    mock.timers.setTime(NOW.getTime());
  }
});

test("at 11 PM a meeting at 1 AM is still the day's next meeting, since the day runs to 4 AM", async () => {
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  // The ferry on the calendar ahead, as the calendar's processor writes it.
  const { nodesAsCalendar } = await import('./claims-seed.ts');
  await nodesAsCalendar(
    [
      {
        id: 'm-ferry',
        label: 'Night ferry',
        at: new Date(2026, 10, 25, 1).toISOString(),
        facts: { invited: false, minutes: 30 }
      }
    ],
    new Date(2026, 10, 24, 23)
  );
  mock.timers.setTime(new Date(2026, 10, 24, 23).getTime());
  try {
    assert.deepEqual((await menuNow()).text.split('\n'), [
      'Next meeting: Night ferry, 1 AM',
      NOW_LINE.nothing
    ]);
  } finally {
    mock.timers.setTime(NOW.getTime());
    await db.query(`delete from calendar_ahead`);
  }
});

test('a cancelled event never takes the plan its live twin partners', async () => {
  const plan = {
    id: 'k-review',
    // Paired by the same title only: no title is matched by meaning.
    title: 'Design review',
    due: { at: '2031-03-12T09:30:00' }
  };
  const cancelled = { start: '2031-03-12T09:00:00', title: 'Design review', cancelled: true };
  const live = { start: '2031-03-12T09:30:00', title: 'Design review' };
  assert.equal((await eventsFor([plan], [cancelled, live])).get('k-review'), live);
});

/** A clean list and the notices setting as never saved, then the choice given, if any. */
async function noticesFrom(choice?: { on?: boolean; cap?: number }) {
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  await db.query(`delete from settings where key = 'notices'`);
  if (choice) await setNoticesChoice(choice);
}

/** What the shell gets on one poll. */
async function poll() {
  const res = await notifyRoute.GET();
  return { res, banner: (await res.json()) as { title: string; body: string | null } | null };
}

/** How the order marks each open item now, by id. */
const marks = async () =>
  Object.fromEntries((await orderList(new Date())).ordered.items.map((p) => [p.id, p.mark]));

test('a Mac notification is on until the user turns it off', async () => {
  await noticesFrom();
  await keeper('k-tide', 'promise', 'Send Sam the tide charts', new Date(Date.now() + 3 * HOUR), {
    to: 'Sam'
  });
  assert.equal((await marks())['k-tide'], 'due-soon');
  assert.equal((await noticesDue()).length, 1, 'on by default');
  await noticesFrom({ on: false });
  await keeper('k-tide', 'promise', 'Send Sam the tide charts', new Date(Date.now() + 3 * HOUR), {
    to: 'Sam'
  });
  assert.deepEqual(await noticesDue(), []);
  assert.equal((await poll()).banner, null);
});

test('an all-day promise wears Due soon from the start of the day before, and notifies only once its due ends within a day', async () => {
  await noticesFrom({ on: true });
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, title_by, due_day, found)
     values ('k-cake', 'promise', 'Bring the cake', 'Sam', 'you', '2026-11-25', now())`
  );
  try {
    // 10 PM: the due starts at 4 AM, 6 hours ahead, and ends at 4 AM the day after, 30 hours ahead.
    mock.timers.setTime(new Date(2026, 10, 24, 22).getTime());
    assert.equal((await marks())['k-cake'], 'due-soon');
    assert.deepEqual(await noticesDue(), []);
    mock.timers.setTime(new Date(2026, 10, 25, 9).getTime());
    assert.deepEqual(
      (await noticesDue()).map((n) => n.id),
      ['k-cake']
    );
  } finally {
    mock.timers.setTime(NOW.getTime());
  }
});

test('only promises the order marks due soon notify, never a slipping one', async () => {
  await noticesFrom({ on: true });
  const now = Date.now();
  await keeper('k-soon', 'promise', 'Send Sam the tide charts', new Date(now + 3 * HOUR), {
    to: 'Sam'
  });
  await keeper('k-slip', 'promise', 'Return the kayak', new Date(now - 5 * HOUR), { to: 'Sam' });
  await keeper('k-later', 'promise', 'Book the ferry', new Date(now + 7 * 24 * HOUR), {
    to: 'Sam'
  });
  // An ask the user took on, due soon too: the order marks it, but it is no promise.
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, title_by, due, committed, found)
     values ('k-ask', 'ask', 'Bring the lanterns', 'Ana', 'them', $1, true, now())`,
    [new Date(now + 3 * HOUR).toISOString()]
  );
  assert.deepEqual(await marks(), {
    'k-soon': 'due-soon',
    'k-slip': 'slipping',
    'k-later': null,
    'k-ask': 'due-soon'
  });

  const due = await noticesDue();
  assert.deepEqual(
    due.map((n) => n.id),
    ['k-soon']
  );
});

test('the daily cap holds until the next user day', async () => {
  await noticesFrom({ on: true, cap: 2 });
  // Wednesday noon: due soon now, and still due soon on Wednesday morning.
  const due = new Date(2026, 10, 25, 12);
  for (const n of [1, 2, 3, 4, 5])
    await keeper(`k-${n}`, 'promise', `Send Sam chart ${n}`, due, { to: 'Sam' });

  const first = (await poll()).banner;
  const second = (await poll()).banner;
  assert.ok(first && second);
  assert.notEqual(first.body, second.body);
  assert.equal((await poll()).banner, null);
  // Tuesday 11 PM is still Tuesday's user day.
  mock.timers.setTime(new Date(2026, 10, 24, 23).getTime());
  try {
    assert.equal((await poll()).banner, null);
    // Wednesday 9 AM: a new day, and a promise not told yet.
    mock.timers.setTime(new Date(2026, 10, 25, 9).getTime());
    const next = (await poll()).banner;
    assert.ok(next);
    assert.ok(![first.body, second.body].includes(next.body), `told again: ${next.body}`);
  } finally {
    mock.timers.setTime(NOW.getTime());
  }
});

test('nothing notifies in protected time', async () => {
  await noticesFrom({ on: true });
  const mem = await memory();
  assert.ok((await addCare('My evenings are free')).ok);
  await keeper('k-tide', 'promise', 'Send Sam the tide charts', new Date(2026, 10, 25, 12), {
    to: 'Sam'
  });
  // Due tonight: urgent, so the order keeps it in view through protected time.
  await keeper('k-oars', 'promise', 'Return the oars', new Date(2026, 10, 24, 23), { to: 'Sam' });
  // Tuesday 8 PM, under the evenings the user keeps free.
  mock.timers.setTime(new Date(2026, 10, 24, 20).getTime());
  try {
    const { ordered } = await orderList(new Date());
    assert.notEqual(ordered.protected, null);
    const oars = ordered.items.find((p) => p.id === 'k-oars');
    assert.deepEqual([oars?.mark, oars?.held], ['due-soon', null]);
    assert.equal((await poll()).banner, null);
    // Wednesday 9:30 AM: out of protected time, the banner comes.
    mock.timers.setTime(new Date(2026, 10, 25, 9, 30).getTime());
    assert.deepEqual((await poll()).banner, {
      title: NOTICE_LINE,
      body: 'Send Sam the tide charts',
      silent: true
    });
  } finally {
    mock.timers.setTime(NOW.getTime());
    await mem.db.query(`delete from cares`);
  }
});

test('every banner is silent', async () => {
  await noticesFrom({ on: true });
  await keeper('k-tide', 'promise', 'Send Sam the tide charts', new Date(Date.now() + 3 * HOUR), {
    to: 'Sam'
  });
  const { res, banner } = await poll();
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(banner, { title: NOTICE_LINE, body: 'Send Sam the tide charts', silent: true });
});

test('banners hide other people’s words and keep user-entered titles', async () => {
  await noticesFrom({ on: true });
  const soon = new Date(Date.now() + 3 * HOUR);
  // A promise in someone else's words: the line they wrote is not the user's.
  await keeper('k-theirs', 'promise', 'Ana: you promised the lanterns', soon);
  // The user's own promise, but it holds a code to get in somewhere: the secrets check holds it.
  await keeper('k-held', 'promise', 'Give Sam the gate code 4471 for the kiln shed', soon, {
    to: 'Sam'
  });
  assert.deepEqual(await marks(), { 'k-theirs': 'due-soon', 'k-held': 'due-soon' });
  assert.deepEqual(await noticesDue(), [
    { id: 'k-theirs', title: NOTICE_LINE, body: null, silent: true },
    {
      id: 'k-held',
      title: NOTICE_LINE,
      body: 'Give Sam the gate code 4471 for the kiln shed',
      silent: true
    }
  ]);
});

test('menu bar and silent notification alert once when background sorting is stopped for over an hour', async (t) => {
  await noticesFrom({ on: true });
  const mem = await memory();
  const agent = { cli: 'claude' as const, profileDir: 'fictional-menu-stall' };
  await mem.setSetting('access', { ...ALL_ON, agent });
  await saveState({ ...NOTING, aiSort: true });
  t.after(async () => {
    trackRequest(agent)({ ok: true });
    mock.timers.setTime(NOW.getTime());
    await mem.setSetting('access', ALL_ON);
    await saveState(NOTING);
  });

  // Start a sign-in outage at NOW: before one hour, neither menu nor notification alerts.
  trackRequest(agent)({ ok: false, why: 'sign-in' }, NOW.getTime());
  assert.equal((await menuNow()).text, NOW_LINE.nothing);
  assert.equal((await poll()).banner, null);

  // One hour later: menu bar puts the alert first, and notify returns one silent alert.
  mock.timers.setTime(NOW.getTime() + SORT_STALL_MS);
  const lines = (await menuNow()).text.split('\n');
  assert.equal(lines[0], 'Sign in to Claude. Background sorting stopped.');
  const first = (await poll()).banner;
  assert.deepEqual(first, {
    title: 'Background sorting stopped.',
    body: 'Sign in to Claude again to resume sorting new messages.',
    silent: true
  });
  // Does not repeat for the same outage.
  assert.equal((await poll()).banner, null);

  // Recovery clears the alert from the menu bar.
  trackRequest(agent)({ ok: true }, NOW.getTime() + SORT_STALL_MS + 1000);
  assert.equal((await menuNow()).text, NOW_LINE.nothing);
});
