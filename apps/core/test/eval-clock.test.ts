// The memory eval's pinned clock (src/lib/server/evals/clock.ts) and the personas built on it. A
// real time is simulated by starting the process with the clock preload and an outer UULI_CLOCK
// and TZ, which is how any process would see that moment and zone; the eval's own settings must
// win over them. Each persona is built at its own moment, the day its words were written for, in
// a far zone, and a document can carry a date of its own. Builds go into temp folders. No model
// weights, no login shell: the full eval at two real times is a check outside npm test
// (tools/persona-env/CLAUDE.md).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { personaFolder } from '../src/lib/server/evals/build-folder.ts';
import {
  CLOCK_PRELOAD,
  EVAL_ZONES,
  evalNowFor,
  evalWallClock,
  onEvalClock,
  type EvalZone
} from '../src/lib/server/evals/clock.ts';

const PERSONAS = join(import.meta.dirname, '../../../tools/persona-env/personas');
const BUILD = join(PERSONAS, '../build.ts');
const THEO = join(PERSONAS, 'theo.json');
const DAY = 86_400_000;
/** Apple's dates count seconds from 2001-01-01. */
const APPLE_MS = 978_307_200_000;

/** Both after the pin, as every real run is: the time the drift was found, and months later on
 * the other side of the date line. */
const REAL_TIMES = [
  { at: '2026-11-20T23:23:00Z', tz: 'America/New_York' },
  { at: '2027-02-14T09:00:00Z', tz: 'Pacific/Kiritimati' }
];

/** Runs `script` with `args` as a process would at the simulated real time, on the eval's clock
 * in `zone` unless `pinned` is false. */
function run(
  real: { at: string; tz: string },
  pinned: boolean,
  script: string[],
  { extraEnv = {}, zone = 'UTC' }: { extraEnv?: NodeJS.ProcessEnv; zone?: EvalZone } = {}
): string {
  const outer = { ...process.env, ...extraEnv, UULI_CLOCK: real.at, TZ: real.tz };
  const clock = pinned ? onEvalClock(outer, undefined, zone) : { args: [], env: outer };
  return execFileSync(process.execPath, ['--import', CLOCK_PRELOAD, ...clock.args, ...script], {
    cwd: join(import.meta.dirname, '..'),
    env: clock.env,
    encoding: 'utf8'
  });
}

/** Every file and folder in a home: its path, its modified and created times and its bytes. */
function snapshot(home: string): string[] {
  return readdirSync(home, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((rel) => {
      const path = join(home, rel);
      const s = lstatSync(path);
      // Git's index keeps each file's inode and change time, which no clock sets; Uuli reads
      // only its paths (`git ls-files`), and those are compared through the commits.
      const bytes = rel.endsWith('.git/index')
        ? 'index'
        : s.isFile()
          ? createHash('sha256').update(readFileSync(path)).digest('hex')
          : 'folder';
      // Linux utimes cannot set the inode birth time. Still compare every mtime and byte.
      return `${rel} ${s.mtimeMs} ${process.platform === 'linux' ? '' : s.birthtimeMs} ${bytes}`;
    });
}

test('a persona built at two real times and zones is the same home on the eval clock', () => {
  const out = mkdtempSync(join(tmpdir(), 'uuli-eval-clock-'));
  try {
    const build = (real: (typeof REAL_TIMES)[number], pinned: boolean, name: string) => {
      run(real, pinned, [BUILD, THEO, join(out, name)]);
      return snapshot(join(out, name, 'home'));
    };
    const first = build(REAL_TIMES[0], true, 'first');
    const second = build(REAL_TIMES[1], true, 'second');
    // Off the eval clock the same build follows the simulated time, so the two above agree
    // because of the pin, not because the simulation never reached them.
    const unpinned = build(REAL_TIMES[1], false, 'unpinned');
    assert.ok(first.length > 40, `files built: ${first.length}`);
    assert.deepEqual(second, first);
    assert.notDeepEqual(unpinned, first);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the eval child's Date, Date.now() and PGlite's now() read the eval clock in each zone", () => {
  const out = mkdtempSync(join(tmpdir(), 'uuli-eval-clock-'));
  try {
    // Memory as the eval child opens it, on a temp folder; no model is loaded. The open database
    // keeps the process alive, so the probe exits once it has printed.
    const probe = `
      const { memory } = await import('@uuli/memory');
      const { rows } = await (await memory()).db.query('select now() as now');
      console.log(JSON.stringify({
        constructed: new Date().getTime(),
        now: Date.now(),
        called: Date(),
        pg: rows[0].now.getTime(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone
      }));
      process.exit(0);`;
    for (const [i, [zone]] of EVAL_ZONES.entries()) {
      // Each zone at one of the real times, so both reach a child.
      const real = REAL_TIMES[i % REAL_TIMES.length];
      const seen = JSON.parse(
        run(real, true, ['--input-type=module', '-e', probe], {
          extraEnv: { UULI_HOME: join(out, `${i}`) },
          zone
        })
      ) as { constructed: number; now: number; called: string; pg: number; zone: string };
      const pin = Date.parse(evalNowFor(undefined, zone));
      // The clock ticks from the pin, so allow the seconds the process takes to get here.
      for (const [what, ms] of [
        ['new Date()', seen.constructed],
        ['Date.now()', seen.now],
        ['Date()', Date.parse(seen.called)],
        ["PGlite's now()", seen.pg]
      ] as const)
        assert.ok(
          ms >= pin && ms < pin + 60_000,
          `${what} in ${zone} at real ${real.at}: ${new Date(ms).toISOString()}`
        );
      assert.equal(seen.zone, zone);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("a test's own Date.now under the clock preload reads as the test set it, and the preload's clock comes back after", () => {
  // Shifted again, a test's clock ran hours ahead of the preload's whenever the pin was ahead of
  // real time, and PGlite then held the test file open for those hours.
  const probe = `
    import { mock } from 'node:test';
    const m = mock.method(Date, 'now', () => 1234);
    const mocked = Date.now();
    m.mock.restore();
    console.log(JSON.stringify({ mocked, after: Date.now() }));`;
  for (const real of REAL_TIMES) {
    const seen = JSON.parse(run(real, false, ['--input-type=module', '-e', probe])) as {
      mocked: number;
      after: number;
    };
    assert.equal(seen.mocked, 1234, `mocked Date.now at ${real.at}`);
    const pin = Date.parse(real.at);
    assert.ok(seen.after >= pin && seen.after < pin + 60_000, new Date(seen.after).toISOString());
  }
});

/** Where each persona is built, a far zone each, so a day read from UTC shows as another day. */
const BUILT_IN: Record<'priya' | 'theo', EvalZone> = {
  priya: 'Pacific/Kiritimati',
  theo: 'Pacific/Pago_Pago'
};

/** The weekday's name of a moment on the wall clock of `zone`. */
const weekdayOf = (ms: number, zone: EvalZone) =>
  new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long' }).format(ms);

/** The folder each persona was built in, as the eval builds one, by id. */
const built = new Map<string, string>();
const folderOf = (id: string): string => {
  const folder = built.get(id);
  assert.ok(folder, `${id} was built`);
  return folder;
};
before(() => {
  // Started as the eval starts a build: on the clock, at the persona's own weekday, in its zone.
  for (const [id, zone] of Object.entries(BUILT_IN)) {
    const folder = personaFolder();
    built.set(id, folder);
    const clock = onEvalClock(process.env, weekdayFor(id), zone);
    execFileSync(process.execPath, [...clock.args, BUILD, join(PERSONAS, `${id}.json`), folder], {
      env: clock.env
    });
  }
});
after(() => {
  for (const folder of built.values()) rmSync(folder, { recursive: true, force: true });
});

/** The weekday a persona's words were written for, from its file. */
function weekdayFor(id: string): number | undefined {
  return (JSON.parse(readFileSync(join(PERSONAS, `${id}.json`), 'utf8')) as { weekday?: number })
    .weekday;
}

/** The `today` the build wrote into the persona's persona.json, as milliseconds. */
function builtToday(id: string): number {
  const { today } = JSON.parse(readFileSync(join(folderOf(id), 'persona.json'), 'utf8')) as {
    today?: string;
  };
  assert.ok(today, `${id}'s persona.json has a today`);
  return Date.parse(today);
}

test("a persona is built in a folder whose path holds no persona's name", () => {
  // The build folder's path is in every AI session folder's name the build writes, so a persona's
  // name there would be a word in every project Uuli reads.
  const names = readdirSync(PERSONAS)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));
  const folders = [...built.values()];
  assert.ok(names.length > 0 && folders.length > 0, 'personas and folders to check');
  for (const folder of folders) {
    const words = folder.toLowerCase().split(/[^a-z]+/);
    for (const name of names) assert.ok(!words.includes(name), `${name} in ${folder}`);
  }
});

const PERSONA_TS = pathToFileURL(join(import.meta.dirname, '../src/lib/server/evals/persona.ts'));

/** The two passes' moments the eval child takes for the persona in `folder`, run on `clock`. */
function passMomentsIn(
  folder: string,
  clock: { args: string[]; env: NodeJS.ProcessEnv }
): { first: string; now: string } {
  const env: NodeJS.ProcessEnv = {
    ...clock.env,
    UULI_HOME: join(folder, 'uuli'),
    UULI_SCAN_HOME: join(folder, 'home'),
    UULI_NO_WATCH: '1',
    UULI_SANDBOX: '1'
  };
  delete env.NODE_TEST_CONTEXT;
  const probe = `
    const { passMoments } = await import(${JSON.stringify(PERSONA_TS.href)});
    const { first, now } = passMoments(${JSON.stringify(folder)});
    console.log(JSON.stringify({ first: first.toISOString(), now: now.toISOString() }));
    process.exit(0);`;
  return JSON.parse(
    execFileSync(process.execPath, [...clock.args, '--input-type=module', '-e', probe], {
      cwd: join(import.meta.dirname, '..'),
      env,
      encoding: 'utf8'
    })
  ) as { first: string; now: string };
}

/** The wall clock in `zone` at an instant, as "YYYY-MM-DD HH:MM". */
const wallIn = (at: string, zone: string) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(Date.parse(at));

test("a persona's moment is the eval's pin for its weekday in its zone, and its first pass 120 days before at the same time", () => {
  const { hour, minute } = evalWallClock();
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  for (const [id, zone] of Object.entries(BUILT_IN)) {
    const weekday = weekdayFor(id);
    const { first, now } = passMomentsIn(folderOf(id), onEvalClock(process.env, weekday, zone));
    assert.equal(now, new Date(evalNowFor(weekday, zone)).toISOString(), `${id} in ${zone}`);
    const day = new Date(Date.parse(`${wallIn(now, zone).slice(0, 10)}T00:00:00Z`) - 120 * DAY);
    assert.equal(wallIn(first, zone), `${day.toISOString().slice(0, 10)} ${time}`, `${id} first`);
  }
});

test('on a day the clocks change, both passes keep the time of day, whatever the clock says', () => {
  const folder = personaFolder();
  try {
    // Each built day is a midnight in New York, one the day summer time ends (25 hours long) and
    // one the day it starts (23 hours). The clock reads 01:30 local two days later, a time
    // between midnight and the user day's 4 AM start, which the moments must never follow.
    for (const { today, real, now, first } of [
      {
        today: '2026-11-01T04:00:00.000Z',
        real: '2026-11-03T06:30:00Z',
        now: '2026-11-02T03:00:00.000Z',
        first: '2026-07-05T02:00:00.000Z'
      },
      {
        today: '2026-03-08T05:00:00.000Z',
        real: '2026-03-10T05:30:00Z',
        now: '2026-03-09T02:00:00.000Z',
        first: '2025-11-09T03:00:00.000Z'
      }
    ]) {
      writeFileSync(join(folder, 'persona.json'), JSON.stringify({ today }));
      const clock = {
        args: ['--import', CLOCK_PRELOAD],
        env: { ...process.env, UULI_CLOCK: real, TZ: 'America/New_York' }
      };
      assert.deepEqual(passMomentsIn(folder, clock), { first, now }, `built ${today}`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a persona is built on the weekday its words were written for', () => {
  for (const { id, day, event, eventDay } of [
    { id: 'priya', day: 'Thursday', event: "Leo's recital", eventDay: 'Friday' },
    { id: 'theo', day: 'Tuesday', event: "Sunday lunch at Mum's", eventDay: 'Sunday' }
  ] as const) {
    const zone = BUILT_IN[id];
    assert.equal(weekdayOf(builtToday(id), zone), day, `${id}'s today in ${zone}`);
    const rows = execFileSync(
      '/usr/bin/sqlite3',
      [
        join(
          folderOf(id),
          'home/Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb'
        ),
        `select o.occurrence_date from OccurrenceCache o join CalendarItem c on c.ROWID = o.event_id where c.summary = '${event.replace(/'/g, "''")}'`
      ],
      { encoding: 'utf8' }
    )
      .trim()
      .split('\n')
      .filter(Boolean);
    assert.equal(rows.length, 1, `${id} has one ${event}`);
    assert.equal(weekdayOf(Number(rows[0]) * 1000 + APPLE_MS, zone), eventDay, event);
  }
});

test('a dated document carries its date', () => {
  const file = statSync(join(folderOf('theo'), 'home/Documents/Channel/Newsletter August.md'));
  const born = process.platform === 'linux' ? file.mtimeMs : file.birthtimeMs;
  const due = builtToday('theo') - 100 * DAY;
  assert.ok(
    Math.abs(born - due) < DAY,
    `born ${new Date(born).toISOString()}, due ${new Date(due).toISOString()}`
  );
});

test("every git repo in a built persona has git's own upkeep off in its own config", () => {
  // Left on, git starts its upkeep after a commit, and its lock files come and go while the build
  // dates every file in the home. Asked with --local, so a global or system setting cannot pass it.
  let checked = 0;
  for (const id of built.keys()) {
    const { repos } = JSON.parse(readFileSync(join(PERSONAS, `${id}.json`), 'utf8')) as {
      repos: { path: string }[];
    };
    for (const { path } of repos) {
      const cwd = join(folderOf(id), 'home', path);
      for (const [key, value] of [
        ['maintenance.auto', 'false'],
        ['gc.auto', '0']
      ])
        assert.equal(
          spawnSync('git', ['config', '--local', '--get', key], { cwd, encoding: 'utf8' }).stdout,
          `${value}\n`,
          `${id} ${path} ${key}`
        );
      checked++;
    }
  }
  assert.ok(checked > 0, 'repos to check');
});
