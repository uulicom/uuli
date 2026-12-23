// Where a stretch in the front app ends. App time counts only what Uuli saw: a look every 20 s,
// and a gap longer than two looks (the Mac slept, the process was napped) ends the stretch one look
// after the last. Idle time is away unless the app in front holds the display awake. The fake
// process runner prints what lsappinfo, ioreg and pmset print, and runs the real title script's
// text here, in this process, against a made-up System Events. Nothing runs a real command.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('front-stretch', { scan: true });

const { memory } = await import('@uuli/memory');
const { FRONT_MS, IDLE_AWAY_MS, currentFront, sampleFront } =
  await import('#lib/server/sources/front.ts');

const MINUTE = 60_000;
const HOUR = 3_600_000;

const ASN = 'ASN:0x0-0x25025:';
type App = { name: string; bundle: string; pid: number };
const CODE: App = { name: 'Code', bundle: 'com.microsoft.VSCode', pid: 706 };
const SLACK: App = { name: 'Slack', bundle: 'com.tinyspeck.slackmacgap', pid: 812 };
/** A process that is not the app in front. */
const ELSEWHERE = 931;

const ran = (ok: boolean, stdout: string) => ({
  ok,
  stdout,
  stderr: '',
  code: ok ? 0 : 1,
  timedOut: false
});

/** One title read: the window's title, and whether the app was frontmost before and after it. */
type Look = { title: string; frontmost: [boolean, boolean] };

/**
 * The Mac as the looks see it: the app in front, how long since the last key or pointer move, the
 * pid holding the display awake, and the title reads still to come (none left: no title).
 */
interface Mac {
  front: App | null;
  idleMs: number;
  holder: number | null;
  looks: Look[];
}

function fakeMac(mac: Mac) {
  return async (file: string, args: string[]) => {
    const app = mac.front;
    // How long since the last key or pointer move, in nanoseconds as ioreg prints it.
    if (file === '/usr/sbin/ioreg')
      return ran(true, `      "HIDIdleTime" = ${Math.round(mac.idleMs * 1e6)}\n`);
    // pmset's own format, measured on macOS 26; the hours run past 24.
    if (file === '/usr/bin/pmset')
      return ran(
        true,
        'Assertion status system-wide:\n   PreventUserIdleDisplaySleep    1\nListed by owning process:\n' +
          (mac.holder === null
            ? ''
            : `   pid ${mac.holder}(Holder (Video)): [0x0000314200058946] 56:24:04 PreventUserIdleDisplaySleep named: "Video Wake Lock"\n`)
      );
    if (file === '/usr/bin/lsappinfo' && args[0] === 'front')
      return ran(true, app ? `${ASN}\n` : '');
    if (file === '/usr/bin/lsappinfo' && args[0] === 'info' && app)
      return ran(
        true,
        `"LSDisplayName"="${app.name}"\n"CFBundleIdentifier"="${app.bundle}"\n"pid"=${app.pid}\n`
      );
    const look = mac.looks.shift();
    if (file === '/usr/bin/osascript' && app && look) {
      let windowRead = false;
      const process = {
        bundleIdentifier: () => app.bundle,
        frontmost: () => look.frontmost[windowRead ? 1 : 0],
        windows: [
          {
            name: () => {
              windowRead = true;
              return look.title;
            }
          }
        ]
      };
      const Application = (name: string) => {
        assert.equal(name, 'System Events');
        return {
          processes: {
            whose: (q: { unixId: number }) => (q.unixId === app.pid ? [process] : [])
          }
        };
      };
      const [, , , script, ...argv] = args;
      const run = new Function('Application', `${script}\nreturn run;`)(Application) as (
        argv: string[]
      ) => string;
      return ran(true, `${run(argv)}\n`);
    }
    return ran(false, '');
  };
}

const watching = async (on: boolean) =>
  (await memory()).setSetting('watch', { on, pausedUntil: null, aiSort: false });

// Each row starts with no stretch under way: a look with the watcher off drops it.
beforeEach(async () => {
  const mem = await memory();
  for (const table of ['events', 'moments']) await mem.db.query(`delete from ${table}`);
  await mem.setSetting('sources', {});
  await mem.setSetting('processors', {});
  await watching(false);
  await sampleFront(fakeMac({ front: null, idleMs: 0, holder: null, looks: [] }));
  await watching(true);
});

/** The focus moments stored, oldest first. */
async function focus() {
  const r = await (
    await memory()
  ).db.query<{ app: string; at: Date; detail: string | null; minutes: number }>(
    `select app, at, detail, minutes from moments where source = 'apps' and kind = 'focus' order by at`
  );
  return r.rows;
}

const minutes = async () => (await focus()).map((m) => [m.app, Math.round(m.minutes)]);

/**
 * A fake clock and a Mac for one row. The clock starts ten hours behind real time, so a clock left
 * ahead cannot keep this process from exiting and the eight hours of sleep stay in the past.
 * `look` looks once at the clock's time; `move` moves the clock on with no look.
 */
function mac(t: import('node:test').TestContext, start: Partial<Mac> = {}) {
  const m: Mac = { front: CODE, idleMs: 0, holder: null, looks: [], ...start };
  const T = Date.now() - 10 * HOUR;
  let clock = T;
  t.mock.method(Date, 'now', () => clock);
  const exec = fakeMac(m);
  return {
    m,
    T,
    now: () => clock,
    look: () => sampleFront(exec),
    move: (ms: number) => {
      clock += ms;
    }
  };
}

test('looking every 20 s in one app, then at another, gives one minute (control)', async (t) => {
  const s = mac(t);
  for (let i = 0; i < 3; i++) {
    await s.look();
    s.move(FRONT_MS);
  }
  s.m.front = SLACK;
  await s.look();
  assert.deepEqual(await minutes(), [['Code', 1]]);
});

test('a Mac that slept with one app in front ends the stretch one look after the last, and a new stretch starts on waking', async (t) => {
  const s = mac(t);
  for (let i = 0; i < 3; i++) {
    await s.look();
    if (i < 2) s.move(FRONT_MS);
  }
  s.move(8 * HOUR);
  await s.look();
  assert.deepEqual(await minutes(), [['Code', 1]]);
  assert.equal(currentFront(s.now())?.since, s.now());
});

test('a Mac that woke to another app ends the first stretch one look after its last', async (t) => {
  const s = mac(t);
  for (let i = 0; i < 3; i++) {
    await s.look();
    if (i < 2) s.move(FRONT_MS);
  }
  s.move(8 * HOUR);
  s.m.front = SLACK;
  await s.look();
  assert.deepEqual(await minutes(), [['Code', 1]]);
});

test('a Mac that slept and woke with eight hours of idle time gives the same minute', async (t) => {
  const s = mac(t);
  for (let i = 0; i < 3; i++) {
    await s.look();
    if (i < 2) s.move(FRONT_MS);
  }
  s.move(8 * HOUR);
  s.m.idleMs = 8 * HOUR;
  await s.look();
  assert.deepEqual(await minutes(), [['Code', 1]]);
  assert.equal(currentFront(s.now()), null);
});

test('right after waking, the stretch in front ends one look after the last, before any new look', async (t) => {
  const s = mac(t);
  for (let i = 0; i < 3; i++) {
    await s.look();
    if (i < 2) s.move(FRONT_MS);
  }
  s.move(8 * HOUR);
  assert.equal(currentFront(s.now())?.end, s.T + 60_000);
});

test('when keys and pointer stop at 8 minutes and the looks go on, the stretch ends at the last input', async (t) => {
  const s = mac(t);
  const input = 8 * MINUTE;
  for (let at = 0; at <= input + IDLE_AWAY_MS; at += FRONT_MS) {
    s.m.idleMs = Math.max(0, at - input);
    await s.look();
    s.move(FRONT_MS);
  }
  assert.deepEqual(await minutes(), [['Code', 8]]);
  assert.equal(currentFront(s.now()), null);
});

/**
 * No key or pointer from the first look on, a look every 20 s for `forMs`, while `holder` holds
 * the display awake.
 */
async function idleWhileHeld(s: ReturnType<typeof mac>, holder: number, forMs: number) {
  s.m.holder = holder;
  for (let at = 0; at <= forMs; at += FRONT_MS) {
    s.m.idleMs = at;
    await s.look();
    if (at < forMs) s.move(FRONT_MS);
  }
}

test('idle time counts as use while the app in front keeps the display awake', async (t) => {
  const s = mac(t);
  await idleWhileHeld(s, CODE.pid, 6 * MINUTE);
  assert.equal(currentFront(s.now())?.since, s.T);
  assert.deepEqual(await minutes(), []);
});

test('idle time is away when another process keeps the display awake (control)', async (t) => {
  const s = mac(t);
  await idleWhileHeld(s, ELSEWHERE, 6 * MINUTE);
  assert.equal(currentFront(s.now()), null);
  assert.deepEqual(await minutes(), []);
});

test('a call that held the display awake for 40 minutes ends at its last held look, not the last key press', async (t) => {
  const s = mac(t);
  await idleWhileHeld(s, CODE.pid, 40 * MINUTE);
  s.m.holder = null;
  s.move(FRONT_MS);
  s.m.idleMs += FRONT_MS;
  await s.look();
  assert.deepEqual(await minutes(), [['Code', 40]]);
  assert.equal(currentFront(s.now()), null);
});

test('a focus moment is written when its stretch ends, without a sweep, with only the titles read while the app stayed in front', async (t) => {
  const s = mac(t, {
    looks: [
      { title: 'Plan.md', frontmost: [true, true] },
      // VS Code left the front while its window was read: that title is another app's moment.
      { title: 'Notes.md', frontmost: [true, false] }
    ]
  });
  await s.look();
  s.move(FRONT_MS);
  await s.look();
  s.move(FRONT_MS);
  s.m.front = null;
  await s.look();
  assert.deepEqual(
    (await focus()).map((m) => [m.app, m.detail]),
    [['Code', 'Plan.md (1 min)']]
  );
  assert.deepEqual(await (await memory()).events({ kinds: ['focus', 'window'] }), []);
});
