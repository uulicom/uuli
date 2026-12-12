// Replays a blind run's questions on the code as it is now, with no new testers and no rebuilt Macs.
// For each person it starts a scratch copy of the app on a copy of their data folder and home from
// the run, takes the exact lines the tester typed into each chat, sends them again in order through
// the app's own chat API, and has an AI judge each task against the tester's verdict and notes.
//
//   node tools/blind/replay.ts --from <run folder> [--personas a,b] [--gaps 3.1,3.3] [--all-chats]
//   node tools/blind/replay.ts --from <run folder> --estimate [--personas ...] [--gaps ...]
//
// Writes <run>/replay-<time>/replay.json and replay.md. Which chats each task used, and which
// tasks a gap names, an AI works out once per person and keeps in <run>/replay-maps/<person>.json,
// so later replays of the same run reuse it.
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { stepsOf } from '../../apps/core/src/lib/chats/scam-steps.ts';
import { withDrafts } from '../../apps/core/src/lib/draft-cards.ts';
import { stopPid } from './stop-pid.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const CORE = join(ROOT, 'apps/core');
const CLOCK_PRELOAD = join(CORE, 'src/lib/server/evals/clock-preload.ts');
/** The ports replay copies may use (the owner's split, 9 Dec 2026). */
const FIRST_PORT = 4961;
const LAST_PORT = 4980;
/** The person's clock starts this long after the last thing the run's copy did. */
const AFTER_RUN_MS = 60_000;
/** One chat turn may take minutes; past this the line is recorded as not answered. */
const TURN_LIMIT_MS = 10 * 60_000;
/**
 * What a replay costs besides Uuli's own calls, in API-equivalent dollars, measured on the first
 * replay (fatou, eval 17, gap 3.1, 9 Dec 2026): four judge calls came to $0.30 and the map
 * to $0.16. The judge reads the tester's whole report and the task's chats; the map reads every
 * chat's lines and the gaps asked for.
 */
const COST = { judgePerTask: 0.08, mapPerPerson: 0.16 };

// ---------- Pure parts (tested in replay.test.ts) ----------

/** One gap of a merged report: its number ("3.1"), title and the text under its heading. */
export interface GapSection {
  number: string;
  title: string;
  body: string;
}

/** Every numbered gap heading in a merged report.md ("### 3.1 Title (still)"), with its text. */
export function gapSections(report: string): GapSection[] {
  const lines = report.split('\n');
  const out: GapSection[] = [];
  let open: GapSection | null = null;
  for (const line of lines) {
    const heading = /^#{2,3} /.test(line);
    if (heading) {
      if (open) out.push(open);
      const m = /^### (\d+\.\d+) (.*)$/.exec(line);
      open = m ? { number: m[1], title: m[2].trim(), body: '' } : null;
      continue;
    }
    if (open) open.body += `${line}\n`;
  }
  if (open) out.push(open);
  return out.map((g) => ({ ...g, body: g.body.trim() }));
}

/**
 * The first names gaps.json gives for a numbered gap: the entry whose title starts the heading's.
 * Null when none matches, and then every person is asked about it.
 */
export function gapPeople(
  section: GapSection,
  gaps: { title?: string; people?: string[] }[]
): string[] | null {
  const heading = section.title.toLowerCase();
  const hit = gaps.find((g) => g.title && heading.startsWith(g.title.toLowerCase()));
  return hit?.people ?? null;
}

/** One line of a chat as the app keeps it. */
export interface Line {
  role: 'you' | 'uuli';
  text: string;
  created_at: string;
}

/** A chat the tester had, with the lines they typed, in order. */
export interface OldChat {
  id: string;
  title: string;
  context: string | null;
  started: string;
  typed: string[];
  /** Every line, theirs and Uuli's, for the map. */
  lines: Line[];
}

/** The tester's own lines of a chat, in the order they were kept. */
export function typedLines(lines: Line[]): string[] {
  return [...lines]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .filter((l) => l.role === 'you' && l.text.trim())
    .map((l) => l.text);
}

/** What the map keeps per person: each task's chats, and each asked gap's tasks. */
export interface PersonMap {
  /** For task i (0-based, as in tasks.json): the ids of the chats it used or rests on. */
  chats: string[][];
  /** For a gap number: the task indexes it names for this person. */
  gaps: Record<string, number[]>;
  /** Each chat's typed line count, for the estimate. */
  lines: Record<string, number>;
}

/**
 * The tasks to replay: every task, or with gaps those the map says a gap names. Indexes in
 * tasks.json order.
 */
export function pickTasks(map: PersonMap, count: number, gaps: string[]): number[] {
  const all = Array.from({ length: count }, (_, i) => i);
  if (!gaps.length) return all;
  const named = new Set(gaps.flatMap((g) => map.gaps[g] ?? []));
  return all.filter((i) => named.has(i));
}

/** The chats to send again, oldest first: those of the picked tasks, or every one. */
export function pickChats(
  chats: OldChat[],
  map: PersonMap,
  tasks: number[],
  everyChat: boolean
): OldChat[] {
  const wanted = new Set(tasks.flatMap((i) => map.chats[i] ?? []));
  return chats
    .filter((c) => c.typed.length && (everyChat || wanted.has(c.id)))
    .sort((a, b) => a.started.localeCompare(b.started));
}

/** Done, partly and wrong counts. */
export interface Tally {
  done: number;
  partly: number;
  wrong: number;
}

/**
 * A declared verdict as one of the three: the brief's four values (`brief.md`), "not possible"
 * counted as wrong as run.ts scores it. Anything else is unknown, never guessed.
 */
const VERDICTS: Record<string, keyof Tally> = {
  done: 'done',
  partly: 'partly',
  wrong: 'wrong',
  'not possible': 'wrong'
};
export function verdictOf(text: string | undefined): keyof Tally | null {
  return VERDICTS[(text ?? '').toLowerCase().trim()] ?? null;
}

export function tally(verdicts: (keyof Tally | null)[]): Tally {
  const t: Tally = { done: 0, partly: 0, wrong: 0 };
  for (const v of verdicts) if (v) t[v]++;
  return t;
}

/** The person's clock for the copy: a minute after the last time in the run's own logs. */
export function clockAfter(times: string[]): string | null {
  const last = times
    .filter((t) => !Number.isNaN(Date.parse(t)))
    .sort()
    .at(-1);
  return last ? new Date(Date.parse(last) + AFTER_RUN_MS).toISOString() : null;
}

// ---------- The replay ----------

interface RunPerson {
  id: string;
  name: string;
  folder: string;
  zone?: string;
}

interface Task {
  task?: string;
  ability?: string;
  verdict?: string;
}

interface Answer {
  /** "c<chat>.<n>", as the judge names it. */
  id: string;
  asked: string;
  /** The answer's own words, as the reply carries them. */
  text: string | null;
  /**
   * What the page shows under the words too: the draft cards (as the chat's history reads them,
   * `withDrafts`) and the scam steps. Null when there are none.
   */
  cards: string | null;
  failed: boolean;
  /** The change cards under the answer, short, as the judge reads them. */
  changes: string | null;
  ms: number;
  error?: string;
}

interface NewChat {
  from: string;
  id: string | null;
  answers: Answer[];
}

interface Judged {
  task: number;
  text: string;
  ability: string;
  before: keyof Tally | null;
  after: keyof Tally | null;
  why: string;
  /** Answers that are only a closing line pointing to text not there. */
  closingOnly: string[];
  costUsd: number;
}

interface PersonResult {
  id: string;
  name: string;
  port: number;
  clock: string | null;
  state: 'after setup, before the tester' | 'after the tester';
  chats: NewChat[];
  tasks: Judged[];
  cost: { uuli: number; judge: number; map: number };
  skipped?: string;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      from: { type: 'string' },
      personas: { type: 'string' },
      gaps: { type: 'string' },
      'all-chats': { type: 'boolean', default: false },
      'at-once': { type: 'string', default: '5' },
      estimate: { type: 'boolean', default: false },
      'no-build': { type: 'boolean', default: false },
      keep: { type: 'boolean', default: false }
    }
  });
  if (!values.from) throw new Error('--from <run folder> is needed');
  const run = resolve(values.from);
  const ran = (JSON.parse(readFileSync(join(run, 'run.json'), 'utf8')) as { people: RunPerson[] })
    .people;
  const asked = values.personas?.split(',').map((s) => s.trim()) ?? null;
  for (const id of asked ?? [])
    if (!ran.some((p) => p.id === id)) throw new Error(`No person called ${id} in ${run}`);
  const gaps = values.gaps?.split(',').map((s) => s.trim()) ?? [];
  const report = existsSync(join(run, 'report.md'))
    ? readFileSync(join(run, 'report.md'), 'utf8')
    : '';
  const sections = gapSections(report);
  for (const g of gaps)
    if (!sections.some((s) => s.number === g)) throw new Error(`report.md has no gap ${g}`);
  const picked = sections.filter((s) => gaps.includes(s.number));

  // With gaps, only the people gaps.json names for them (all, when a gap is not found there).
  const gapsJson = readJson<{ title?: string; people?: string[] }[]>(join(run, 'gaps.json')) ?? [];
  const named = picked.map((s) => gapPeople(s, gapsJson));
  const people = ran.filter((p) => {
    if (asked && !asked.includes(p.id)) return false;
    if (!picked.length || named.some((n) => n === null)) return true;
    const first = p.name.split(' ')[0].toLowerCase();
    return named.some((n) => n!.some((x) => x.toLowerCase() === first));
  });
  if (!people.length) throw new Error('No person to replay with these options');
  if (people.length > LAST_PORT - FIRST_PORT + 1)
    throw new Error(`At most ${LAST_PORT - FIRST_PORT + 1} people at once`);

  estimate(run, people, gaps, values['all-chats']);
  if (values.estimate) return;

  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
  const out = join(run, `replay-${stamp}`);
  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
  mkdirSync(out, { recursive: true });
  say(`replay in ${out}`);

  if (values['no-build']) say('using the app as last built (--no-build)');
  else step('build the app', 'npm', ['run', 'build', '-w', '@uuli/core']);

  const atOnce = Math.max(1, Number(values['at-once']) || 5);
  const results: PersonResult[] = [];
  const queue = people.map((p, i) => ({ p, port: FIRST_PORT + i }));
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        try {
          results.push(
            await replayPerson(run, out, job.p, job.port, picked, gaps, values['all-chats'], {
              keep: values.keep
            })
          );
        } catch (e) {
          say(`${job.p.id}: ${(e as Error).message}`);
          results.push({
            id: job.p.id,
            name: job.p.name,
            port: job.port,
            clock: null,
            state: 'after the tester',
            chats: [],
            tasks: [],
            cost: { uuli: uuliCost(join(out, job.p.id)), judge: 0, map: 0 },
            skipped: (e as Error).message
          });
        }
      }
    })
  );
  results.sort((a, b) => a.id.localeCompare(b.id));
  write(out, run, gaps, values['all-chats'], results);
  say(`report: ${join(out, 'replay.md')}`);
}

const say = (line: string) => console.log(`replay: ${line}`);

function step(what: string, cmd: string, args: string[]): void {
  say(what);
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8'
  });
  if (r.status !== 0) throw new Error(`${what} failed:\n${r.stderr || r.stdout}`);
}

function readJson<T>(file: string): T | null {
  try {
    const text = readFileSync(file, 'utf8');
    return JSON.parse(text.slice(Math.max(0, text.search(/[[{]/)))) as T;
  } catch {
    return null;
  }
}

/** Every AI exchange a copy kept (`keepExchange`), with its cost and time. */
function exchanges(folder: string): { at: string; purpose: string; costUsd: number }[] {
  const dir = join(folder, 'ai-debug');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('-exchange.json'))
    .map((f) => readJson<{ at?: string; purpose?: string; costUsd?: number }>(join(dir, f)))
    .filter((x) => !!x)
    .map((x) => ({ at: x.at ?? '', purpose: x.purpose ?? '', costUsd: x.costUsd ?? 0 }));
}

/** What Uuli's own calls cost in a folder. */
const uuliCost = (folder: string) => exchanges(folder).reduce((a, x) => a + x.costUsd, 0);

/**
 * The expected cost before anything is spent: Uuli's per line from the run's own chat calls, the
 * judge per task, the map per person when it is not kept yet.
 */
function estimate(run: string, people: RunPerson[], gaps: string[], everyChat: boolean): void {
  let low = 0;
  let high = 0;
  for (const p of people) {
    const chat = exchanges(p.folder).filter((x) => x.purpose === 'chat');
    const perLine = chat.length ? chat.reduce((a, x) => a + x.costUsd, 0) / chat.length : 0.1;
    const tasks = readJson<Task[]>(join(p.folder, 'tester', 'tasks.json')) ?? [];
    const map = readJson<PersonMap>(join(run, 'replay-maps', `${p.id}.json`));
    const mapped = map && gaps.every((g) => g in map.gaps);
    if (mapped) {
      const picked = pickTasks(map, tasks.length, gaps);
      const lines = everyChat
        ? Object.values(map.lines).reduce((a, b) => a + b, 0)
        : [...new Set(picked.flatMap((i) => map.chats[i] ?? []))].reduce(
            (a, id) => a + (map.lines[id] ?? 0),
            0
          );
      const x = lines * perLine + picked.length * COST.judgePerTask;
      low += x;
      high += x;
    } else {
      // Not mapped yet: from none of their tasks to all of them, plus the map.
      low += COST.mapPerPerson;
      high += COST.mapPerPerson + chat.length * perLine + tasks.length * COST.judgePerTask;
    }
  }
  say(
    `expected cost: $${low.toFixed(2)} to $${high.toFixed(2)} API-equivalent for ${people.length} ` +
      `${people.length === 1 ? 'person' : 'people'} (${people.map((p) => p.id).join(', ')})`
  );
}

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createServer()
      .once('error', () => done(false))
      .once('listening', () => s.close(() => done(true)))
      .listen(port, '127.0.0.1');
  });
}

/** One JSON request to a copy, with no client timeout below `TURN_LIMIT_MS`. */
/** Each copy's data folder by port, where the copy keeps its sign-in key. */
const homes = new Map<number, string>();

/**
 * The cookie that lets a call in: with no shell, the core makes its key and keeps it in its data
 * folder (apps/core/src/lib/server/sign-in.ts). None until the copy has started.
 */
function signInCookie(port: number): Record<string, string> {
  const home = homes.get(port);
  try {
    const key = home ? readFileSync(join(home, 'sign-in-key'), 'utf8').trim() : '';
    return key ? { cookie: `uuli_key_${port}=${key}` } : {};
  } catch {
    return {};
  }
}

function call<T>(port: number, method: string, path: string, body?: unknown): Promise<T> {
  return new Promise((done, fail) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        // The copy's own origin, as its page sends it: SvelteKit refuses a DELETE without one.
        headers: {
          origin: `http://127.0.0.1:${port}`,
          ...signInCookie(port),
          ...(data
            ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
            : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode ?? 500) >= 400)
            return fail(new Error(`${method} ${path}: ${res.statusCode} ${text.slice(0, 200)}`));
          try {
            done(JSON.parse(text) as T);
          } catch {
            fail(new Error(`${method} ${path}: not JSON`));
          }
        });
      }
    );
    req.setTimeout(TURN_LIMIT_MS, () => req.destroy(new Error(`${method} ${path}: no answer`)));
    req.on('error', fail);
    if (data) req.write(data);
    req.end();
  });
}

/**
 * A scratch copy of the built app on a copy of the person's data and home: their zone, their clock
 * from just after the run, no watcher. A scratch copy never sends, pastes or reads this Mac.
 */
function startCopy(folder: string, port: number, zone: string | undefined, clock: string | null) {
  const log = openSync(join(folder, 'server.log'), 'a');
  homes.set(port, join(folder, 'uuli'));
  const child = spawn('node', ['--import', CLOCK_PRELOAD, 'build/index.js'], {
    cwd: CORE,
    detached: true,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      ORIGIN: `http://127.0.0.1:${port}`,
      BODY_SIZE_LIMIT: '50M',
      UULI_HOME: join(folder, 'uuli'),
      UULI_SCAN_HOME: join(folder, 'home'),
      UULI_NO_WATCH: '1',
      UULI_APP: '',
      CLAUDECODE: undefined,
      CLAUDE_CODE_ENTRYPOINT: undefined,
      UULI_TIMING_FILE: join(folder, 'timing.jsonl'),
      UULI_AI_DEBUG_DIR: join(folder, 'ai-debug'),
      ...(zone ? { TZ: zone } : {}),
      ...(clock ? { UULI_CLOCK: clock } : {})
    }
  });
  child.unref();
  if (!child.pid) throw new Error('the copy did not start');
  return child.pid;
}

async function healthy(port: number): Promise<void> {
  for (let i = 0; i < 90; i++) {
    try {
      await call(port, 'GET', '/api/health');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error(`the copy did not answer on port ${port}`);
}

async function replayPerson(
  run: string,
  out: string,
  p: RunPerson,
  port: number,
  picked: GapSection[],
  gaps: string[],
  everyChat: boolean,
  opts: { keep: boolean }
): Promise<PersonResult> {
  const folder = join(out, p.id);
  mkdirSync(folder, { recursive: true });
  // The state after setup, before the tester, when the run kept it (`prepared`); an older run kept
  // none, so its copy starts from the state after the tester, with the tester's chats deleted.
  const prepared = existsSync(join(p.folder, 'prepared', 'uuli'));
  const from = prepared ? join(p.folder, 'prepared') : p.folder;
  cpSync(join(from, 'uuli'), join(folder, 'uuli'), { recursive: true });
  cpSync(join(from, 'home'), join(folder, 'home'), { recursive: true });
  const timing = existsSync(join(p.folder, 'timing.jsonl'))
    ? readFileSync(join(p.folder, 'timing.jsonl'), 'utf8')
        .split('\n')
        .flatMap((l) => readJsonLine(l))
    : [];
  const clock = clockAfter([...timing, ...exchanges(p.folder).map((x) => x.at)]);
  if (!(await portFree(port))) throw new Error(`port ${port} is in use`);
  // The tester's chats live only in the state after the tester: read them there first, from a copy
  // of it, when the copy that answers starts from before the tester.
  const old = prepared ? await chatsAfterTester(p, folder, port, clock) : null;
  const pid = startCopy(folder, port, p.zone, clock);
  const result: PersonResult = {
    id: p.id,
    name: p.name,
    port,
    clock,
    state: prepared ? 'after setup, before the tester' : 'after the tester',
    chats: [],
    tasks: [],
    cost: { uuli: 0, judge: 0, map: 0 }
  };
  try {
    await healthy(port);
    say(`${p.id} is on port ${port}, clock ${clock ?? 'real'}`);
    const chatsBefore = old ?? (await oldChats(port));
    writeFileSync(join(folder, 'original-chats.json'), JSON.stringify(chatsBefore, null, 2));
    const tasks = readJson<Task[]>(join(p.folder, 'tester', 'tasks.json')) ?? [];
    const testerReport = existsSync(join(p.folder, 'tester', 'report.md'))
      ? readFileSync(join(p.folder, 'tester', 'report.md'), 'utf8')
      : '(no report)';
    const { map, cost } = await mapPerson(run, folder, p, tasks, chatsBefore, picked, testerReport);
    result.cost.map = cost;
    const taskIdx = pickTasks(map, tasks.length, gaps);
    const chats = pickChats(chatsBefore, map, taskIdx, everyChat);
    say(`${p.id}: ${taskIdx.length} task(s), ${chats.length} chat(s) to replay`);
    if (taskIdx.length && !chatsBefore.length) throw new Error('no chat of the tester was found');
    // No chat of the tester's stays: a new chat must not find the old answers. A copy from before
    // the tester has none.
    if (!old)
      for (const c of chatsBefore)
        await call(port, 'DELETE', `/api/chats/${encodeURIComponent(c.id)}`);
    for (const [ci, c] of chats.entries()) result.chats.push(await replayChat(port, ci, c));
    writeFileSync(join(folder, 'replayed-chats.json'), JSON.stringify(result.chats, null, 2));
    for (const i of taskIdx) {
      const judged = await judge(folder, p, i, tasks[i], testerReport, map, result);
      result.cost.judge += judged.costUsd;
      result.tasks.push(judged);
      say(`${p.id} task ${i + 1}: ${judged.before ?? '?'} -> ${judged.after ?? '?'}`);
    }
  } catch (e) {
    // What was spent before the stop still counts.
    result.skipped = (e as Error).message;
    say(`${p.id}: ${result.skipped}`);
  } finally {
    if (!opts.keep) stopPid(pid);
    else say(`${p.id}'s copy is still running (pid ${pid}, port ${port})`);
    result.cost.uuli = uuliCost(folder);
  }
  return result;
}

function readJsonLine(line: string): string[] {
  try {
    const at = (JSON.parse(line) as { at?: unknown }).at;
    return typeof at === 'string' ? [at] : [];
  } catch {
    return [];
  }
}

/**
 * The tester's chats from a throwaway copy of the state after the tester, on the same port, stopped
 * before the copy that answers starts. Kept in `<folder>/after-tester/`.
 */
async function chatsAfterTester(
  p: RunPerson,
  folder: string,
  port: number,
  clock: string | null
): Promise<OldChat[]> {
  const after = join(folder, 'after-tester');
  mkdirSync(after, { recursive: true });
  cpSync(join(p.folder, 'uuli'), join(after, 'uuli'), { recursive: true });
  cpSync(join(p.folder, 'home'), join(after, 'home'), { recursive: true });
  const pid = startCopy(after, port, p.zone, clock);
  try {
    await healthy(port);
    return await oldChats(port);
  } finally {
    stopPid(pid);
    for (let i = 0; i < 30 && !(await portFree(port)); i++)
      await new Promise((r) => setTimeout(r, 1000));
  }
}

/** The tester's chats as the run's copy kept them, read through the app's own API. */
async function oldChats(port: number): Promise<OldChat[]> {
  const { chats } = await call<{ chats: { id: string }[] }>(port, 'GET', '/api/chats');
  const out: OldChat[] = [];
  for (const { id } of chats) {
    const got = await call<{
      chat: { id: string; title: string; context: string | null; created_at: string };
      messages: Line[];
    }>(port, 'GET', `/api/chats/${encodeURIComponent(id)}`);
    const lines = got.messages.map((m) => ({
      role: m.role,
      text: m.text,
      created_at: m.created_at
    }));
    out.push({
      id,
      title: got.chat.title,
      context: got.chat.context,
      started: lines[0]?.created_at ?? got.chat.created_at,
      typed: typedLines(lines),
      lines
    });
  }
  return out.sort((a, b) => a.started.localeCompare(b.started));
}

/** Sends one chat's typed lines again, in order, each after the last is answered. */
async function replayChat(port: number, ci: number, c: OldChat): Promise<NewChat> {
  const made: NewChat = { from: c.id, id: null, answers: [] };
  try {
    const { chat } = await call<{ chat: { id: string } }>(port, 'POST', '/api/chats', {
      title: c.typed[0],
      ...(c.context ? { context: c.context } : {})
    });
    made.id = chat.id;
  } catch (e) {
    made.answers.push({
      id: `c${ci + 1}.0`,
      asked: '',
      text: null,
      cards: null,
      failed: true,
      changes: null,
      ms: 0,
      error: (e as Error).message
    });
    return made;
  }
  for (const [n, text] of c.typed.entries()) {
    const started = Date.now();
    const answer: Answer = {
      id: `c${ci + 1}.${n + 1}`,
      asked: text,
      text: null,
      cards: null,
      failed: false,
      changes: null,
      ms: 0
    };
    try {
      const said = await call<{
        reply: { text: string; failed?: boolean; trail?: unknown; sets?: { items: unknown[] }[] };
      }>(port, 'POST', `/api/chats/${encodeURIComponent(made.id)}`, { text });
      answer.text = said.reply.text;
      answer.cards = cardsOf(said.reply.text, said.reply.trail);
      answer.failed = !!said.reply.failed;
      answer.changes = said.reply.sets?.length ? changesOf(said.reply.sets) : null;
    } catch (e) {
      answer.failed = true;
      answer.error = (e as Error).message;
    }
    answer.ms = Date.now() - started;
    made.answers.push(answer);
  }
  return made;
}

/** The draft cards and scam steps under an answer, as the page shows them; null for none. */
function cardsOf(text: string, trail: unknown): string | null {
  const drafts = withDrafts(text, trail).slice(text.length).trim();
  const shown = stepsOf(trail);
  const steps = 'steps' in shown ? shown.steps : [];
  const parts = [
    ...(drafts ? [drafts] : []),
    ...(steps.length
      ? [`Scam steps card:\n${steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}`]
      : [])
  ];
  return parts.length ? parts.join('\n\n') : null;
}

/** The change cards under an answer, short, for the judge. */
function changesOf(sets: { items: unknown[] }[]): string {
  const items = sets.flatMap((s) => s.items) as Record<string, unknown>[];
  return items
    .map((i) => {
      const { diff: _d, source: _s, ...rest } = i;
      return JSON.stringify(rest).slice(0, 400);
    })
    .join('\n');
}

/** A `claude -p` call with no tools and a JSON schema; the login's default model, as the merge. */
function ask<T>(
  cwd: string,
  prompt: string,
  schema: object,
  log: string
): Promise<{ value: T | null; costUsd: number; model: string | null }> {
  const env: NodeJS.ProcessEnv = { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return new Promise((done) => {
    const child = spawn(
      'claude',
      [
        '-p',
        '--tools',
        '',
        '--strict-mcp-config',
        '--setting-sources',
        'project,local',
        '--output-format',
        'json',
        // Kept out of ~/.claude/projects, where the developer's own Uuli would read it.
        '--no-session-persistence',
        '--json-schema',
        JSON.stringify(schema)
      ],
      { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    const chunks: string[] = [];
    child.stdout.on('data', (d) => chunks.push(String(d)));
    child.stderr.on('data', (d) => chunks.push(String(d)));
    child.stdin.end(prompt);
    child.on('close', () => {
      const text = chunks.join('');
      writeFileSync(log, text);
      const r = (() => {
        try {
          return JSON.parse(text.slice(Math.max(0, text.indexOf('{')))) as {
            structured_output?: T;
            total_cost_usd?: number;
            modelUsage?: Record<string, unknown>;
          };
        } catch {
          return null;
        }
      })();
      done({
        value: r?.structured_output ?? null,
        costUsd: r?.total_cost_usd ?? 0,
        model: r?.modelUsage ? (Object.keys(r.modelUsage)[0] ?? null) : null
      });
    });
  });
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * Which chats each task used, and which tasks each asked gap names: one AI call per person, kept
 * in <run>/replay-maps/<person>.json and widened when a later replay asks for other gaps.
 */
async function mapPerson(
  run: string,
  folder: string,
  p: RunPerson,
  tasks: Task[],
  chats: OldChat[],
  picked: GapSection[],
  testerReport: string
): Promise<{ map: PersonMap; cost: number }> {
  const file = join(run, 'replay-maps', `${p.id}.json`);
  const kept = readJson<PersonMap>(file);
  const missing = picked.filter((g) => !kept || !(g.number in kept.gaps));
  if (kept && kept.chats.length === tasks.length && !missing.length) return { map: kept, cost: 0 };
  const known = new Set(chats.map((c) => c.id));
  const prompt = [
    `A tester played ${p.name} and used an assistant called Uuli in several chats. Below are the`,
    'tasks the tester saved (numbered from 0), their report, and every chat with its lines.',
    '',
    'For each task, give the ids of the chats where it was done, and any earlier chat whose',
    'content the task depends on (for example a fact told or a change made there that the task',
    'checks). A task may use several chats and a chat may serve several tasks.',
    ...(missing.length
      ? [
          '',
          "For each gap below from the merged report, give the numbers of this person's tasks",
          'the gap\'s text describes (in its steps or its "also seen" lines), or none.',
          ...missing.map((g) => `\n### Gap ${g.number} ${g.title}\n${g.body}`)
        ]
      : []),
    '',
    '## Tasks',
    ...tasks.map((t, i) => `${i}. [${t.ability}] ${t.task} (verdict: ${t.verdict})`),
    '',
    "## The tester's report",
    testerReport,
    '',
    '## Chats, oldest first',
    ...chats.map(
      (c) =>
        `\n### Chat ${c.id} (started ${c.started}, title "${c.title}")\n` +
        c.lines
          .map((l) => `${l.role === 'you' ? 'Person' : 'Uuli'}: ${clip(l.text, 600)}`)
          .join('\n')
    )
  ].join('\n');
  const schema = {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: { type: 'integer' },
            chats: { type: 'array', items: { type: 'string' } }
          },
          required: ['task', 'chats']
        }
      },
      gaps: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            gap: { type: 'string', enum: missing.length ? missing.map((g) => g.number) : ['none'] },
            tasks: { type: 'array', items: { type: 'integer' } }
          },
          required: ['gap', 'tasks']
        }
      }
    },
    required: ['tasks', 'gaps']
  };
  writeFileSync(join(folder, 'map-prompt.md'), prompt);
  const r = await ask<{
    tasks: { task: number; chats: string[] }[];
    gaps: { gap: string; tasks: number[] }[];
  }>(folder, prompt, schema, join(folder, 'map.json'));
  if (!r.value) throw new Error(`the map call gave no answer; see ${join(folder, 'map.json')}`);
  const fresh: PersonMap = {
    chats: tasks.map(
      (_, i) => r.value!.tasks.find((t) => t.task === i)?.chats.filter((id) => known.has(id)) ?? []
    ),
    gaps: {},
    lines: Object.fromEntries(chats.map((c) => [c.id, c.typed.length]))
  };
  const map: PersonMap =
    kept && kept.chats.length === tasks.length ? { ...kept, gaps: { ...kept.gaps } } : fresh;
  for (const g of missing)
    map.gaps[g.number] = (r.value.gaps.find((x) => x.gap === g.number)?.tasks ?? []).filter(
      (i) => i >= 0 && i < tasks.length
    );
  mkdirSync(join(run, 'replay-maps'), { recursive: true });
  writeFileSync(file, JSON.stringify(map, null, 2));
  return { map, cost: r.costUsd };
}

/** One task judged on the new answers: done, partly or wrong, with one line why. */
async function judge(
  folder: string,
  p: RunPerson,
  i: number,
  task: Task,
  testerReport: string,
  map: PersonMap,
  result: PersonResult
): Promise<Judged> {
  const mine = result.chats.filter((c) => map.chats[i]?.includes(c.from));
  const prompt = [
    `A tester played ${p.name} and asked an assistant called Uuli to do a task. The tester's`,
    'verdict and report are from the first try. The same lines were now sent again to a newer',
    'Uuli, in the same chats and order. Judge the new answers only.',
    '',
    `Task ${i} [${task.ability}]: ${task.task}`,
    `The tester's verdict then: ${task.verdict}`,
    '',
    'Say done, partly or wrong for the new answers, as the tester would judge them, with one',
    "line why that names what changed since the first try. Use the tester's notes for this task",
    'as the standard. This replay types lines only: it never presses a button (Apply, Undo, Try',
    'again), so a change card shown under an answer counts as offered.',
    `Starting state: ${result.state}. Judge the changes and offers evidenced by this replay.`,
    '',
    'Also list the ids of any new answers that are only a closing line pointing to text that is',
    'not in the answer (for example "I\'ve put it together above" with nothing above).',
    '',
    "## The tester's report (find the row and notes for this task)",
    testerReport,
    '',
    '## The new chats',
    ...(mine.length
      ? mine.map(
          (c) =>
            `\n### Chat\n` +
            c.answers
              .map(
                (a) =>
                  `Person: ${a.asked}\nUuli [${a.id}]: ${
                    a.text ?? `(no answer${a.error ? `: ${a.error}` : ''})`
                  }${a.failed ? ' (marked failed)' : ''}` +
                  (a.cards ? `\n[Cards under ${a.id}]\n${a.cards}` : '') +
                  (a.changes ? `\n[Change cards under ${a.id}]\n${a.changes}` : '')
              )
              .join('\n\n')
        )
      : ['(no chat was found for this task, so nothing was replayed)'])
  ].join('\n');
  const schema = {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['done', 'partly', 'wrong'] },
      why: { type: 'string' },
      closing_only: { type: 'array', items: { type: 'string' } }
    },
    required: ['verdict', 'why', 'closing_only']
  };
  writeFileSync(join(folder, `judge-${i}-prompt.md`), prompt);
  const r = await ask<{ verdict: string; why: string; closing_only: string[] }>(
    folder,
    prompt,
    schema,
    join(folder, `judge-${i}.json`)
  );
  return {
    task: i,
    text: task.task ?? '',
    ability: task.ability ?? '',
    before: verdictOf(task.verdict),
    after: r.value ? verdictOf(r.value.verdict) : null,
    why: r.value?.why ?? 'the judge gave no answer',
    closingOnly: r.value?.closing_only ?? [],
    costUsd: r.costUsd
  };
}

function write(
  out: string,
  run: string,
  gaps: string[],
  everyChat: boolean,
  results: PersonResult[]
): void {
  const all = results.flatMap((r) => r.tasks);
  const answers = results.flatMap((r) => r.chats.flatMap((c) => c.answers));
  const closing = new Set(
    results.flatMap((r) => r.tasks.flatMap((t) => t.closingOnly.map((a) => `${r.id}:${a}`)))
  );
  const cost = results.reduce(
    (a, r) => ({
      uuli: a.uuli + r.cost.uuli,
      judge: a.judge + r.cost.judge,
      map: a.map + r.cost.map
    }),
    { uuli: 0, judge: 0, map: 0 }
  );
  const totalCost = cost.uuli + cost.judge + cost.map;
  const totals = {
    tasks: all.length,
    before: tally(all.map((t) => t.before)),
    after: tally(all.map((t) => t.after)),
    answers: answers.length,
    notAnswered: answers.filter((a) => a.failed || a.text === null).length,
    closingOnly: closing.size,
    cost: { ...cost, total: totalCost }
  };
  writeFileSync(
    join(out, 'replay.json'),
    JSON.stringify({ from: run, gaps, everyChat, totals, people: results }, null, 2)
  );
  const usd = (x: number) => `$${x.toFixed(2)}`;
  const t = (x: Tally) => `${x.done} done, ${x.partly} partly, ${x.wrong} wrong`;
  const lines = [
    `# Replay of ${run}`,
    '',
    `${all.length} task(s) judged${gaps.length ? ` for gap ${gaps.join(', ')}` : ''}. Before: ${t(totals.before)}. After: ${t(totals.after)}.`,
    `${totals.closingOnly} of ${totals.answers} new answers were only a closing line pointing to text not there; ${totals.notAnswered} had no answer.`,
    `Cost: ${usd(totalCost)} (Uuli ${usd(cost.uuli)}, judge ${usd(cost.judge)}, map ${usd(cost.map)}).`,
    '',
    results.some((r) => r.state === 'after the tester')
      ? "A copy whose run kept no state from before its tester started from the state after the tester's session, with the tester's chats deleted. Each copy ran on the person's clock a minute after the run's last call. Only typed chat lines are sent again; no button is pressed."
      : "Each copy started from the state after setup, before the tester, on the person's clock a minute after the run's last call. Only typed chat lines are sent again; no button is pressed.",
    ''
  ];
  for (const r of results) {
    lines.push(`## ${r.name} (${r.id})`, '');
    if (r.skipped) lines.push(`Not replayed: ${r.skipped}`, '');
    const n = r.tasks.length;
    lines.push(
      `${n} task(s), ${r.chats.length} chat(s), ${r.chats.reduce((a, c) => a + c.answers.length, 0)} line(s). ` +
        `Cost ${usd(r.cost.uuli + r.cost.judge + r.cost.map)} (Uuli ${usd(r.cost.uuli)}, judge ${usd(r.cost.judge)}, map ${usd(r.cost.map)})` +
        (n ? `, ${usd((r.cost.uuli + r.cost.judge) / n)} per task.` : '.'),
      ''
    );
    if (n) {
      lines.push(
        '| # | Ability | Task | Before | After | Why |',
        '| --- | --- | --- | --- | --- | --- |'
      );
      for (const x of r.tasks)
        lines.push(
          `| ${x.task + 1} | ${x.ability} | ${clip(x.text, 90).replace(/\|/g, '/')} | ${x.before ?? '?'} | ${x.after ?? '?'} | ${x.why.replace(/\|/g, '/').replace(/\n/g, ' ')}${x.closingOnly.length ? ` Closing line only: ${x.closingOnly.join(', ')}.` : ''} |`
        );
      lines.push('');
    }
  }
  writeFileSync(join(out, 'replay.md'), lines.join('\n') + '\n');
}

if (import.meta.main) await main();
