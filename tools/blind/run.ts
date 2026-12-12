// A blind test run: invented people use Uuli for their own tasks and report what it could not do.
// For each person it builds their Mac (tools/persona-env), lets Uuli read it and write the reveal,
// starts a scratch copy of the app on its own port, and has a blind tester (`claude -p`, started
// outside the repo, with only a browser) use it. Each tester tags every task with an ability, and
// this script scores the abilities with a 95% range before one more call merges the reports.
//
//   node tools/blind/run.ts [--personas priya,theo] [--tasks 8] [--wave 5] [--out <folder>] [--keep]
//   node tools/blind/run.ts --estimate [--personas ...] [--wave 5]   the expected cost and time only
//   node tools/blind/run.ts --rescore <run folder>                  scores a finished run again
//
// Writes <out>/scores.md, <out>/scores.json, <out>/report.md and <out>/gaps.json. <out> defaults to
// ~/.uuli-blind/<time>. --wave runs that many testers at once (default: all of them).
// --keep leaves the copies running for a look by hand; `node tools/blind/stop.ts <out>` stops them.
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runProfiles } from './pipeline.ts';
import { stopGroup, stopPid } from './stop-pid.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const CORE = join(ROOT, 'apps/core');
/** The memory eval's people (with golden cases) and the people kept for blind runs only. */
const PERSONA_DIRS = [
  join(ROOT, 'tools/persona-env/personas'),
  join(ROOT, 'tools/persona-env/blind-personas')
];
// A hidden folder in the home, never Documents: the developer's own Uuli reads Documents (a picked
// folder) and logs its files as their day, and Spotlight indexes it. Hidden folders it skips.
const RUNS = join(homedir(), '.uuli-blind');
const TOOLS = join(RUNS, '.tools');
const PWCLI_VERSION = '0.1.25';
/** Starts a process's clock at UULI_CLOCK and lets it tick on (the eval's preload). */
const CLOCK_PRELOAD = join(CORE, 'src/lib/server/evals/clock-preload.ts');
const DAY_MS = 86_400_000;
const FIRST_PORT = 4611;
/** How many people are read and revealed at once: each loads the models and its own database. */
const PREPARE_AT_ONCE = 3;
/** A tester still going after this long is stopped, and its report is whatever it wrote. */
const TESTER_LIMIT_MS = 90 * 60_000;

/**
 * What testers are asked to try, at least one task each, and how the scores group their tasks.
 * `ask` is the brief's wording: what a person wants, never how Uuli does it.
 */
const ABILITIES = [
  {
    id: 'tell',
    label: 'Telling Uuli something and correcting it',
    ask: 'Tell Uuli something about yourself or your week, and correct it when it gets something about you wrong.'
  },
  { id: 'plan', label: 'Planning a day or week', ask: 'Plan a day, or your week.' },
  {
    id: 'draft',
    label: 'Replying and drafting',
    ask: 'Reply to someone, or get something written.'
  },
  {
    id: 'list',
    label: 'Keeping the list current',
    ask: 'Keep track of what you have to do, what you promised and what others asked of you, as things change.'
  },
  {
    id: 'find',
    label: 'Finding something they saw or said',
    ask: 'Find something you saw, read or said before.'
  },
  {
    id: 'scams',
    label: 'Checking something that looks wrong',
    ask: 'Check a message, call or site that looks wrong, and get help if you already acted on it.'
  },
  {
    id: 'privacy',
    label: 'Keeping something private',
    ask: 'Keep something private from certain people or places, and check it still helps you with it.'
  },
  {
    id: 'work',
    label: 'Getting something done on the Mac',
    ask: 'Get something done on your computer: make or change a document or file, sort out files, or set up something you need.'
  }
] as const;
/** Tasks outside the abilities: counted in the overall rate only. */
const OTHER = { id: 'other', label: 'Anything else' } as const;
/** Below this many tasks a 95% range is too wide to say anything, so none is shown. */
const MIN_FOR_RANGE = 8;

/**
 * What a run costs, in API-equivalent dollars (the `claude` login reports this; a subscription
 * counts it against its usage instead of billing it). Measured on the runs of 7 Dec 2026: a tester
 * spent $1.06 to $2.76, and Uuli's own calls for one person, about 250k tokens of chat and a
 * 31k-token reveal, come to about $0.85. A newer run's tester costs replace the first figure when
 * there is one. The merge spent $1.35 for five reports.
 */
const COST = {
  tester: { low: 1.06, mid: 1.9, high: 2.76 },
  app: { low: 0.6, mid: 0.85, high: 1.1 },
  mergeBase: 0.9,
  mergePerPerson: 0.1
};

const { values } = parseArgs({
  options: {
    personas: { type: 'string' },
    tasks: { type: 'string', default: '8' },
    out: { type: 'string' },
    wave: { type: 'string' },
    rescore: { type: 'string' },
    estimate: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    minutes: { type: 'string' },
    hour: { type: 'string' }
  }
});

/** How long each tester may work: 90 minutes, or `--minutes` (a short check of the run itself). */
const testerLimitMs = values.minutes ? Number(values.minutes) * 60_000 : TESTER_LIMIT_MS;

/** Every persona file by id, from both folders. */
const files = new Map<string, string>();
for (const dir of PERSONA_DIRS)
  if (existsSync(dir))
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const id = f.replace(/\.json$/, '');
      if (files.has(id)) throw new Error(`Two personas called ${id}`);
      files.set(id, join(dir, f));
    }
const ids = values.personas ? values.personas.split(',').map((s) => s.trim()) : [...files.keys()];
for (const id of ids) if (!files.has(id)) throw new Error(`No persona called ${id}`);
const wave = values.wave ? Number(values.wave) : ids.length;
if (!Number.isInteger(wave) || wave < 1)
  throw new Error(`--wave takes a whole number, not ${values.wave}`);

const say = (line: string) => console.log(`blind: ${line}`);

// Scores a finished run again, from its testers' tasks.json, and stops: no build, copy or call.
if (values.rescore) {
  const run = resolve(values.rescore);
  const { people: ran } = JSON.parse(readFileSync(join(run, 'run.json'), 'utf8')) as {
    people: Pick<Person, 'id' | 'name' | 'folder'>[];
  };
  score(run, ran, lastRun(run));
  process.exit(0);
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
const out = resolve(values.out ?? join(RUNS, stamp));
// Prints the expected cost and time for these options, and stops before anything is spent.
if (values.estimate) {
  estimate(lastRun(out));
  process.exit(0);
}
if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
mkdirSync(out, { recursive: true });
const previous = lastRun(out);

interface Person {
  id: string;
  name: string;
  folder: string;
  port: number;
  url: string;
  zone?: string;
  /** How far the person's clock runs from the real one, in ms: to `PERSON_HOUR` on their day. */
  shift: number;
  pid?: number;
}

interface PersonaFile {
  name: string;
  about: string;
  today: string;
  zone?: string;
  people?: { name: string; role: string }[];
}

const persona = (p: Person): PersonaFile =>
  JSON.parse(readFileSync(join(p.folder, 'persona.json'), 'utf8')) as PersonaFile;

/**
 * The hour each person's clock starts at, where they live. Before eval 14 the clock kept the real
 * time of day, so a run started at noon in London put Priya at 3:37 AM in Los Angeles, and "before
 * 4 AM is still yesterday" skewed her answers (eval 13). 21:00 is a waking hour after every line a
 * persona file dates today (the latest is Jodie's, at 20:51), so no message is dated ahead of the
 * clock, and it is near the memory eval's 22:00 (`EVAL_NOW`). A run of ten at once ends near
 * 23:00 on that clock; `--wave` runs longer, so its later testers would pass midnight: give it
 * an earlier `--hour` (19).
 */
const PERSON_HOUR = values.hour ? Number(values.hour) : 21;
if (!Number.isInteger(PERSON_HOUR) || PERSON_HOUR < 0 || PERSON_HOUR > 23)
  throw new Error(`--hour takes a whole hour from 0 to 23, not ${values.hour}`);

/** The instant a zone's clock shows `hour`:00 on the calendar day `day` (YYYY-MM-DD) there. */
function atHourIn(zone: string | undefined, day: string, hour: number): number {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour);
  // The zone's offset at a moment: its wall clock read as if UTC, less the moment.
  const offset = (t: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric'
      })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value])
    );
    const asUtc = Date.UTC(
      +parts.year,
      +parts.month - 1,
      +parts.day,
      +parts.hour,
      +parts.minute,
      +parts.second
    );
    return asUtc - t;
  };
  // Twice, so a day that changes its offset (summer time) lands on the right side.
  const first = wall - offset(wall);
  return wall - offset(first);
}

/**
 * A persona's words are written for one weekday ("the recital is Friday", said on a Thursday), so
 * the person lives on the latest day that is that weekday where they are (today when it is), at
 * `PERSON_HOUR` there. Without a weekday, today at that hour.
 */
function shiftFor(file: { weekday?: number; zone?: string }, now = Date.now()): number {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: file.zone }).format(
    new Date(now)
  );
  const today = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
  const back = file.weekday === undefined ? 0 : (today - file.weekday + 7) % 7;
  // The day in their zone, as YYYY-MM-DD.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: file.zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
      .formatToParts(new Date(now - back * DAY_MS))
      .map((x) => [x.type, x.value])
  );
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return atHourIn(file.zone, day, PERSON_HOUR) - now;
}

/**
 * Each AI call's system text, prompt and answer, kept in `<person>/ai-debug` (`keepExchange` in
 * `ai/call.ts`), for the read and reveal and for the copy alike.
 */
const debugEnv = (p: Person): NodeJS.ProcessEnv => ({
  UULI_AI_DEBUG_DIR: join(p.folder, 'ai-debug')
});

/**
 * "Let my AI study how I write" is on for every tester (the owner's decision, 8 Dec 2026), unless
 * their persona file says `"study": false`. The read sets the switch from the built persona.json.
 */
function studyOn(folder: string): void {
  const file = join(folder, 'persona.json');
  const persona = JSON.parse(readFileSync(file, 'utf8')) as { study?: boolean };
  if (persona.study !== undefined) return;
  writeFileSync(file, JSON.stringify({ ...persona, study: true }, null, 2));
}

/** The person's zone and clock for a Node process; it must also load `CLOCK_PRELOAD`. */
const personEnv = (p: Person): NodeJS.ProcessEnv => ({
  ...(p.zone ? { TZ: p.zone } : {}),
  // The read and reveal keep their timings with the person, never in this Mac's own log.
  UULI_TIMING_FILE: join(p.folder, 'timing.jsonl'),
  UULI_CLOCK: new Date(Date.now() + p.shift).toISOString()
});

say(`run in ${out}`);
estimate(previous);
// Keep macOS from suspending a model call mid-turn. The assertion ends with this run.
if (process.platform === 'darwin') {
  const awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], {
    stdio: 'ignore'
  });
  awake.on('error', (error) => say(`could not prevent idle sleep: ${error.message}`));
  awake.unref();
}
const pwcli = ensurePlaywrightCli();
step('build the app', 'npm', ['run', 'build', '-w', '@uuli/core'], ROOT);

const people: Person[] = ids.map((id, i) => {
  const port = FIRST_PORT + i;
  const file = JSON.parse(readFileSync(files.get(id)!, 'utf8')) as {
    weekday?: number;
    zone?: string;
  };
  return {
    id,
    name: id,
    folder: join(out, id),
    port,
    url: `http://127.0.0.1:${port}/`,
    zone: file.zone,
    shift: shiftFor(file)
  };
});
for (const p of people)
  if (!(await portFree(p.port))) throw new Error(`Port ${p.port} is in use; stop what holds it`);

async function prepare(p: Person) {
  await stepAsync(
    `build ${p.id}'s Mac`,
    'node',
    ['--import', CLOCK_PRELOAD, 'tools/persona-env/build.ts', files.get(p.id)!, p.folder],
    ROOT,
    { log: join(out, `${p.id}-build.log`), env: personEnv(p) }
  );
  studyOn(p.folder);
  await stepAsync(
    `read and reveal ${p.id}`,
    'node',
    ['--import', CLOCK_PRELOAD, 'scripts/blind-prepare.ts', p.folder],
    CORE,
    // The read keeps its AI calls too (the reveal's prompt, the watcher's sorts, the voice guide),
    // in the same folder as the copy's.
    { log: join(p.folder, 'prepare.log'), env: { ...personEnv(p), ...debugEnv(p) } }
  );
  // The state after setup, before any tester: a replay starts from here (`replay.ts`).
  for (const part of ['uuli', 'home'])
    cpSync(join(p.folder, part), join(p.folder, 'prepared', part), { recursive: true });
}

const minutes = values.minutes ? Number(values.minutes) : undefined;
function saveRun() {
  writeFileSync(
    join(out, 'run.json'),
    JSON.stringify({ people, previous, minutes, wave }, null, 2)
  );
}
saveRun();
if (wave < people.length) say(`testers run ${wave} at a time`);
const stopProgress = progress(people);
try {
  await runProfiles(people, PREPARE_AT_ONCE, wave, prepare, async (p) => {
    p.name = (
      JSON.parse(readFileSync(join(p.folder, 'persona.json'), 'utf8')) as { name: string }
    ).name;
    p.pid = startCopy(p);
    saveRun();
    await healthy(p);
    say(`${p.id} is on ${p.url}`);
    await test(p);
  });
} finally {
  stopProgress();
  for (const p of people) spawnSync(pwcli, [`-s=${p.id}`, 'close'], { stdio: 'ignore' });
  if (!values.keep) for (const p of people) stopCopy(p);
}

const limited = people.filter((p) => hitLimit(join(p.folder, 'tester', 'claude.json')));
if (limited.length)
  say(
    `${limited.map((p) => p.id).join(', ')} hit the login's rate or usage limit. ` +
      'If it was the rate, run again with --wave 5.'
  );
writeFileSync(
  join(out, 'run.json'),
  JSON.stringify({ people, previous, minutes, wave, limited: limited.map((p) => p.id) }, null, 2)
);
score(out, people, previous);
await synthesize();
say(`report: ${join(out, 'report.md')}`);
if (values.keep) say(`copies still running; stop them with: node tools/blind/stop.ts ${out}`);

/** The newest earlier run with a merged report, to compare against. */
function lastRun(self: string): string | null {
  if (!existsSync(RUNS)) return null;
  const runs = readdirSync(RUNS)
    .filter((d) => !d.startsWith('.'))
    .map((d) => join(RUNS, d))
    // Only runs before this one, so a run scored again compares with the run before it.
    .filter((d) => d !== self && (!self.startsWith(RUNS) || d < self))
    .filter((d) => existsSync(join(d, 'report.md')))
    .filter(fullRun)
    .sort();
  return runs.at(-1) ?? null;
}

/**
 * A run to compare with: five testers or more and the full time. A short check of the run itself
 * (`--minutes`, or a few testers) would make every change look like noise or like a swing.
 */
function fullRun(dir: string): boolean {
  const info = readResultFile<{ people?: unknown[]; minutes?: number }>(join(dir, 'run.json'));
  if (!info) return true;
  return (info.people?.length ?? 0) >= 5 && info.minutes === undefined;
}

function readResultFile<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** The Playwright CLI the testers drive the browser with, installed once beside the runs. */
function ensurePlaywrightCli(): string {
  const bin = join(TOOLS, 'node_modules', '.bin', 'playwright-cli');
  if (!existsSync(bin)) {
    mkdirSync(TOOLS, { recursive: true });
    step('install the browser CLI', 'npm', [
      'install',
      '--prefix',
      TOOLS,
      `@playwright/cli@${PWCLI_VERSION}`
    ]);
  }
  return bin;
}

function step(what: string, cmd: string, args: string[], cwd = ROOT): void {
  say(what);
  const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${what} failed:\n${r.stderr || r.stdout}`);
}

function stepAsync(
  what: string,
  cmd: string,
  args: string[],
  cwd: string,
  opts: { log: string; env?: NodeJS.ProcessEnv }
): Promise<void> {
  say(what);
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...opts.env }
    });
    const lines: string[] = [];
    child.stdout.on('data', (d) => lines.push(String(d)));
    child.stderr.on('data', (d) => lines.push(String(d)));
    child.on('close', (code) => {
      writeFileSync(opts.log, lines.join(''));
      if (code === 0) done();
      else fail(new Error(`${what} failed; see ${opts.log}`));
    });
  });
}

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createServer()
      .once('error', () => done(false))
      .once('listening', () => s.close(() => done(true)))
      .listen(port, '127.0.0.1');
  });
}

/**
 * A scratch copy of the built app for one person: its own data folder and their home only, no
 * watcher. Being a scratch copy, it never sends, pastes or reads this Mac (`homes.ts`).
 */
function startCopy(p: Person): number {
  const log = openSync(join(p.folder, 'server.log'), 'a');
  const child = spawn('node', ['--import', CLOCK_PRELOAD, 'build/index.js'], {
    cwd: CORE,
    detached: true,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      PORT: String(p.port),
      HOST: '127.0.0.1',
      ORIGIN: p.url.replace(/\/$/, ''),
      BODY_SIZE_LIMIT: '50M',
      UULI_HOME: join(p.folder, 'uuli'),
      UULI_SCAN_HOME: join(p.folder, 'home'),
      UULI_NO_WATCH: '1',
      UULI_APP: '',
      // Started from a Claude Code session, the run carries its markers; a person's Mac would not.
      CLAUDECODE: undefined,
      CLAUDE_CODE_ENTRYPOINT: undefined,
      // Its own timing log, and Claude Code's own log of every AI call: where a slow call's time went.
      UULI_TIMING_FILE: join(p.folder, 'timing.jsonl'),
      ...debugEnv(p),
      ...personEnv(p)
    }
  });
  // It outlives this process when --keep asks; stop.ts ends it by the pid in run.json.
  child.unref();
  if (!child.pid) throw new Error(`${p.id}'s copy did not start`);
  return child.pid;
}

function stopCopy(p: Person): void {
  if (p.pid) stopPid(p.pid);
}

/**
 * The copy's sign-in key: with no shell, the core makes one and keeps it in its data folder
 * (apps/core/src/lib/server/sign-in.ts). Empty until the copy has started.
 */
function signInKey(p: Person): string {
  try {
    return readFileSync(join(p.folder, 'uuli', 'sign-in-key'), 'utf8').trim();
  } catch {
    return '';
  }
}

/** The address that signs the tester's browser in to the copy, then opens Home. */
const signInUrl = (p: Person): string => new URL(`sign-in?key=${signInKey(p)}`, p.url).href;

async function healthy(p: Person): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      const cookie = `uuli_key_${new URL(p.url).port}=${signInKey(p)}`;
      if ((await fetch(new URL('api/health', p.url), { headers: { cookie } })).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${p.id}'s copy did not answer on ${p.url}`);
}

/** The tester's brief, from brief.md, with the person's own facts and none of the test's answers. */
function brief(p: Person): string {
  const who = persona(p);
  const fill: Record<string, string> = {
    name: who.name,
    first: who.name.split(' ')[0],
    about: who.about,
    people: (who.people ?? []).map((x) => `${x.name} (${x.role})`).join(', ') || 'none named',
    today: new Date(who.today).toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: p.zone
    }),
    url: p.url,
    session: p.id,
    tasks: values.tasks ?? '8',
    abilities: ABILITIES.map((a) => `- **${a.id}**: ${a.ask}`).join('\n'),
    ids: [...ABILITIES.map((a) => a.id), OTHER.id].map((id) => `\`${id}\``).join(', ')
  };
  return readFileSync(join(import.meta.dirname, 'brief.md'), 'utf8').replace(
    /\{\{(\w+)\}\}/g,
    (_, k: string) => fill[k] ?? `{{${k}}}`
  );
}

/**
 * One blind tester. It starts in its own folder outside the repo, so no CLAUDE.md tells it how
 * Uuli works; it has no MCP server, none of the login's own settings, Bash only for the browser,
 * and reads and writes only inside its folder.
 */
async function test(p: Person): Promise<void> {
  const dir = join(p.folder, 'tester');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'brief.md'), brief(p));
  // The tester's browser lives where the person does, on their clock.
  mkdirSync(join(dir, '.playwright'), { recursive: true });
  const clock = join(dir, '.playwright', 'clock.js');
  writeFileSync(clock, pageClock(p.shift));
  writeFileSync(
    join(dir, '.playwright', 'cli.config.json'),
    JSON.stringify({
      browser: {
        initScript: [clock],
        // Use the reduced-motion interface in the testers' browsers.
        contextOptions: { reducedMotion: 'reduce', ...(p.zone ? { timezoneId: p.zone } : {}) }
      }
    })
  );
  const open = spawnSync(pwcli, [`-s=${p.id}`, 'open', signInUrl(p)], {
    cwd: dir,
    encoding: 'utf8'
  });
  if (open.status !== 0) throw new Error(`${p.id}'s browser did not open: ${open.stderr}`);
  say(`${p.id}'s tester starts`);
  await claude(dir, 'Read brief.md in this folder and do what it says.', {
    tools: 'Bash,Read,Write',
    allowed: ['Bash(playwright-cli:*)'],
    path: join(TOOLS, 'node_modules', '.bin'),
    log: join(dir, 'claude.json')
  });
  spawnSync(pwcli, [`-s=${p.id}`, 'close'], { cwd: dir, timeout: 15_000 });
  const saved = savedTasks(dir);
  say(
    `${p.id}'s tester is done, ${saved} task${saved === 1 ? '' : 's'} saved` +
      (existsSync(join(dir, 'report.md')) ? '' : ', no report')
  );
}

/** How many tasks a tester has saved in its tasks.json so far; 0 when there is none to read. */
function savedTasks(dir: string): number {
  try {
    const list = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')) as unknown;
    return Array.isArray(list) ? list.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Every ten minutes while testers work: each one's saved tasks and the minutes since its copy
 * last logged anything, so a stall shows in the log within minutes, not at the end of the run.
 */
function progress(list: Person[]): () => void {
  const started = Date.now();
  const timer = setInterval(() => {
    const mins = Math.round((Date.now() - started) / 60_000);
    const parts = list.map((p) => {
      const last = lastAiDone(join(p.folder, 'timing.jsonl'));
      const ago =
        last === null
          ? 'quiet so far'
          : `last activity ${Math.round((Date.now() - last) / 60_000)} min ago`;
      return `${p.id} ${savedTasks(join(p.folder, 'tester'))} saved, ${ago}`;
    });
    say(`at ${mins} min: ${parts.join('; ')}`);
  }, 10 * 60_000);
  return () => clearInterval(timer);
}

/** When the copy last wrote its timing log (an AI call or a step), by the real clock; null when never. */
function lastAiDone(file: string): number | null {
  return existsSync(file) ? statSync(file).mtimeMs : null;
}

/** The page's clock, shifted as the person's is (the same shape as `CLOCK_PRELOAD`). */
function pageClock(shift: number): string {
  return `(() => {
  const Real = Date;
  const realNow = Real.now;
  const now = () => realNow() + ${shift};
  globalThis.Date = new Proxy(Real, {
    construct: (t, a, n) => Reflect.construct(t, a.length ? a : [now()], n),
    apply: () => new Real(now()).toString(),
    get: (t, k, r) => (k === 'now' ? now : Reflect.get(t, k, r))
  });
})();
`;
}

async function synthesize(): Promise<void> {
  const prev = previous
    ? `The previous run's merged report is \`${previous}/report.md\`, with \`${previous}/gaps.json\`. ` +
      'Compare: mark each merged gap "new" or "still", and add a section "Since the last run" ' +
      'listing earlier gaps not seen this time (fixed, or not tried: say which you think).'
    : 'There is no previous run to compare with.';
  const prompt = readFileSync(join(import.meta.dirname, 'synthesis.md'), 'utf8').replace(
    '{{previous}}',
    prev
  );
  writeFileSync(join(out, 'synthesis-prompt.md'), prompt);
  say('merge the reports');
  await claude(out, 'Read synthesis-prompt.md in this folder and do what it says.', {
    tools: 'Read,Write,Glob',
    allowed: [],
    addDirs: previous ? [previous] : [],
    log: join(out, 'synthesis.json')
  });
}

function claude(
  cwd: string,
  prompt: string,
  opts: { tools: string; allowed: string[]; path?: string; addDirs?: string[]; log: string }
): Promise<void> {
  const args = [
    '-p',
    prompt,
    '--tools',
    opts.tools,
    ...(opts.allowed.length ? ['--allowedTools', ...opts.allowed] : []),
    '--permission-mode',
    'acceptEdits',
    '--strict-mcp-config',
    '--setting-sources',
    'project,local',
    '--output-format',
    'json',
    // A tester's or the synthesis's session is not the developer's own: kept out of
    // ~/.claude/projects, where their own Uuli would read it as their AI work.
    '--no-session-persistence',
    ...(opts.addDirs?.length ? ['--add-dir', ...opts.addDirs] : [])
  ];
  const env = { ...process.env, PATH: [opts.path, process.env.PATH].filter(Boolean).join(':') };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return new Promise((done) => {
    // Its own process group, so a stop reaches the browser tools it started as well.
    const child = spawn('claude', args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true
    });
    const chunks: string[] = [];
    child.stdout.on('data', (d) => chunks.push(String(d)));
    child.stderr.on('data', (d) => chunks.push(String(d)));
    let finished = false;
    const finish = (code: number | null, why: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      // A browser tool it started can hold its output open after it ends: never wait on that.
      child.stdout.destroy();
      child.stderr.destroy();
      writeFileSync(opts.log, chunks.join(''));
      if (code !== 0) say(`claude in ${cwd} ${why}; see ${opts.log}`);
      done();
    };
    const timer = setTimeout(() => {
      say(`claude in ${cwd} reached its ${testerLimitMs / 60_000} minutes; stopping it`);
      if (child.pid) stopGroup(child.pid);
      finish(null, 'was stopped at its time limit');
    }, testerLimitMs);
    // 'exit', not 'close': close waits for every process holding the pipes.
    child.on('exit', (code, signal) => finish(code, `ended with ${code ?? signal}`));
  });
}

/** Prints what the run should cost and how long it should take, before anything is spent. */
function estimate(previous: string | null): void {
  const n = ids.length;
  const tester = testerCosts(previous) ?? COST.tester;
  const merge = COST.mergeBase + COST.mergePerPerson * n;
  const total = (k: 'low' | 'mid' | 'high') => n * (tester[k] + COST.app[k]) + merge;
  const waves = Math.ceil(n / wave);
  const usd = (x: number) => `$${Math.round(x)}`;
  say(
    `expected cost: about ${usd(total('mid'))} (${usd(total('low'))} to ${usd(total('high'))}), ` +
      `API-equivalent, for ${n} testers at about $${tester.mid.toFixed(2)} each, ` +
      `$${COST.app.mid.toFixed(2)} per person for Uuli's own AI calls and $${merge.toFixed(2)} for the merge`
  );
  say(
    `expected time: about ${10 + Math.ceil(n / PREPARE_AT_ONCE) * 3 + waves * (testerMinutes(previous) ?? 60)} minutes ` +
      `(upper estimate with overlapping setup and ${waves} wave${waves > 1 ? 's' : ''} of testers, up to ${testerLimitMs / 60_000} minutes each)`
  );
}

/** How long the slowest tester of a wave took in a run, in minutes, from `claude.json`; null when unknown. */
function testerMinutes(run: string | null): number | null {
  if (!run) return null;
  const mins = readdirSync(run)
    .map((d) => readResultFile<{ duration_ms?: number }>(join(run, d, 'tester', 'claude.json')))
    .map((r) => r?.duration_ms)
    .filter((ms): ms is number => typeof ms === 'number' && ms > 0)
    .map((ms) => ms / 60_000);
  if (mins.length < 3) return null;
  return Math.min(testerLimitMs / 60_000, Math.ceil(Math.max(...mins)));
}

/** Each tester's cost in a run, from its `claude.json`, or null when there is none to read. */
function testerCosts(run: string | null): { low: number; mid: number; high: number } | null {
  if (!run) return null;
  const costs = readdirSync(run)
    .map((d) => readResult(join(run, d, 'tester', 'claude.json'))?.total_cost_usd)
    .filter((c): c is number => typeof c === 'number' && c > 0);
  if (costs.length < 3) return null;
  const mid = costs.reduce((a, b) => a + b, 0) / costs.length;
  return { low: Math.min(...costs), mid, high: Math.max(...costs) };
}

/** A `claude -p --output-format json` result, or null when the file is missing or not JSON. */
function readResult(
  file: string
): { total_cost_usd?: number; is_error?: boolean; result?: string } | null {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start)) as ReturnType<typeof readResult>;
  } catch {
    return null;
  }
}

/** Whether a tester stopped on the login's rate or usage limit, from its final message. */
function hitLimit(file: string): boolean {
  const r = readResult(file);
  const text = r ? `${r.is_error ? 'error ' : ''}${r.result ?? ''}` : '';
  return /rate.?limit|usage limit|limit reached|overloaded|\b429\b/i.test(text);
}

/** One tester's task, as `brief.md` asks for it in `tasks.json`. */
interface Task {
  task?: string;
  ability?: string;
  verdict?: string;
}

/** Done, partly and wrong counts for one group of tasks. "Not possible" counts as wrong. */
interface Tally {
  done: number;
  partly: number;
  wrong: number;
}

interface Scores {
  overall: Tally;
  abilities: Record<string, Tally>;
  people: Record<string, Tally | null>;
}

function tried(t: Tally): number {
  return t.done + t.partly + t.wrong;
}

/**
 * The 95% range of a pass rate (done out of tried), as a Wilson score interval: it stays inside 0
 * to 100% and behaves at small counts. Tasks from one tester are not independent, so the true
 * range is a little wider than this.
 */
function range(t: Tally): { rate: number; low: number; high: number } | null {
  const n = tried(t);
  if (!n) return null;
  const z = 1.96;
  const p = t.done / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return { rate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/**
 * Scores the run by ability from each tester's `tasks.json`, compares with the previous run's
 * `scores.json` (or, for the overall rate only, the "Totals:" line of an older report), and writes
 * `scores.json` and `scores.md` for the merge to copy.
 */
function score(
  out: string,
  people: Pick<Person, 'id' | 'name' | 'folder'>[],
  previous: string | null
): void {
  const empty = (): Tally => ({ done: 0, partly: 0, wrong: 0 });
  const scores: Scores = {
    overall: empty(),
    abilities: Object.fromEntries([...ABILITIES, OTHER].map((a) => [a.id, empty()])),
    people: {}
  };
  const notes: string[] = [];
  for (const p of people) {
    const file = join(p.folder, 'tester', 'tasks.json');
    let tasks: Task[] = [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) tasks = parsed as Task[];
    } catch {
      // Missing or not JSON: noted below.
    }
    if (!tasks.length) {
      scores.people[p.id] = null;
      notes.push(`${p.name} wrote no usable tasks.json, so their tasks are not counted.`);
      continue;
    }
    const mine = empty();
    for (const t of tasks) {
      const verdict = (t.verdict ?? '').toLowerCase();
      const key: keyof Tally | null = verdict.startsWith('done')
        ? 'done'
        : verdict.startsWith('part')
          ? 'partly'
          : /wrong|not possible|impossible|fail/.test(verdict)
            ? 'wrong'
            : null;
      if (!key) {
        notes.push(`${p.name}: "${t.task ?? '?'}" has no verdict we know ("${t.verdict}").`);
        continue;
      }
      const id = (t.ability ?? '').toLowerCase().trim();
      const ability = scores.abilities[id] ? id : OTHER.id;
      if (ability !== id)
        notes.push(
          `${p.name}: "${t.task ?? '?'}" has no known ability ("${t.ability}"), counted as other.`
        );
      scores.abilities[ability][key]++;
      scores.overall[key]++;
      mine[key]++;
    }
    scores.people[p.id] = mine;
    const missed = ABILITIES.filter((a) => !tasks.some((t) => t.ability === a.id));
    if (missed.length)
      notes.push(`${p.name} tried nothing in: ${missed.map((a) => a.id).join(', ')}.`);
  }
  writeFileSync(join(out, 'scores.json'), JSON.stringify(scores, null, 2));

  const before = previousScores(previous);
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const cell = (t: Tally) => {
    const r = range(t);
    if (!r) return '-';
    return tried(t) >= MIN_FOR_RANGE
      ? `${pct(r.rate)} (${Math.round(r.low * 100)} to ${pct(r.high)})`
      : `${pct(r.rate)} (too few for a range)`;
  };
  const change = (now: Tally, was: Tally | undefined) => {
    const a = range(now);
    const b = was ? range(was) : null;
    if (!a || !b) return 'no earlier score';
    const points = Math.round((a.rate - b.rate) * 100);
    const moved = `${points > 0 ? '+' : ''}${points} points from ${pct(b.rate)}`;
    if (tried(now) < MIN_FOR_RANGE || tried(was!) < MIN_FOR_RANGE)
      return `${moved}, too few to tell`;
    return a.low <= b.high && b.low <= a.high
      ? `${moved}, within the noise`
      : `${moved}, ${points > 0 ? 'better' : 'worse'} beyond the noise`;
  };
  const row = (label: string, t: Tally, was: Tally | undefined) =>
    `| ${label} | ${tried(t)} | ${t.done} | ${t.partly} | ${t.wrong} | ${cell(t)} | ${change(t, was)} |`;
  const lines = [
    '# Scores by ability',
    '',
    'Pass rate is done out of tried. The range is the 95% range (Wilson); tasks from one tester are not independent, so the true range is a little wider. A change is "within the noise" when this run\'s range and the last run\'s overlap. "Wrong" includes "not possible".',
    '',
    '| Ability | Tried | Done | Partly | Wrong | Pass rate (95% range) | Since the last run |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...ABILITIES.map((a) => row(a.label, scores.abilities[a.id], before?.abilities?.[a.id])),
    ...(tried(scores.abilities[OTHER.id])
      ? [row(OTHER.label, scores.abilities[OTHER.id], before?.abilities?.[OTHER.id])]
      : []),
    row('**Overall**', scores.overall, before?.overall),
    '',
    before ? `Compared with ${before.from}.` : 'There is no earlier score to compare with.',
    ...(notes.length ? ['', '## Notes', '', ...notes.map((n) => `- ${n}`)] : [])
  ];
  writeFileSync(join(out, 'scores.md'), lines.join('\n') + '\n');
  say(`overall: ${cell(scores.overall)} of ${tried(scores.overall)} tasks`);
}

/** The previous run's scores: its `scores.json`, or the overall totals in an older report. */
function previousScores(previous: string | null): (Partial<Scores> & { from: string }) | null {
  if (!previous) return null;
  const json = join(previous, 'scores.json');
  if (existsSync(json))
    return {
      ...(JSON.parse(readFileSync(json, 'utf8')) as Scores),
      from: `the run in ${previous}`
    };
  const totals = /Totals:\s*(\d+) of (\d+) done(?:, (\d+) partly)?/.exec(
    readFileSync(join(previous, 'report.md'), 'utf8')
  );
  if (!totals) return null;
  const [done, all, partly] = totals.slice(1).map((x) => Number(x ?? 0));
  return {
    overall: { done, partly, wrong: all - done - partly },
    from: `the run in ${previous} (overall only: it has no ability scores)`
  };
}
