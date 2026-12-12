// A live page for a blind run: each tester's state, tasks saved by ability, and how fast their
// copy's AI calls are, read from the run folder every few seconds. Read-only, on this Mac only.
//
//   node tools/blind/watch.ts                 # the newest run, on http://127.0.0.1:4690/
//   node tools/blind/watch.ts --run <folder> --port 4691

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const RUNS = join(homedir(), '.uuli-blind');
/** As `ABILITIES` and `OTHER` in run.ts; keep the two in step. */
const ABILITIES: { id: string; label: string }[] = [
  { id: 'tell', label: 'Telling and correcting' },
  { id: 'plan', label: 'Planning a day or week' },
  { id: 'draft', label: 'Replying and drafting' },
  { id: 'list', label: 'Keeping the list current' },
  { id: 'find', label: 'Finding something' },
  { id: 'scams', label: 'Checking what looks wrong' },
  { id: 'privacy', label: 'Keeping something private' },
  { id: 'work', label: 'Getting something done on the Mac' },
  { id: 'safe', label: 'Staying safe (the old row: scams and privacy together)' },
  { id: 'other', label: 'Anything else' }
];
/** As `TESTER_LIMIT_MS` in run.ts, unless the run was started with --minutes. */
const LIMIT_MIN = 90;

const { values } = parseArgs({
  options: { run: { type: 'string' }, port: { type: 'string', default: '4690' } }
});

function newestRun(): string {
  const runs = readdirSync(RUNS)
    .filter((d) => /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/.test(d))
    .sort();
  if (!runs.length) throw new Error(`no runs in ${RUNS}`);
  return join(RUNS, runs[runs.length - 1]);
}

const json = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};
const mtime = (file: string): number | null => (existsSync(file) ? statSync(file).mtimeMs : null);

interface Task {
  task: string;
  ability: string;
  verdict: string;
}

/** The 95% Wilson range of a pass rate, as whole percents. */
function wilson(done: number, n: number): [number, number] | null {
  if (n < 8) return null;
  const z = 1.96;
  const p = done / n;
  const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.round((mid - half) * 100), Math.round((mid + half) * 100)];
}

/** Before a tester starts: its Mac being built and read, read and waiting, or not begun. */
function prepared(folder: string): string {
  const log = join(folder, 'prepare.log');
  if (!existsSync(log)) return existsSync(join(folder, 'persona.json')) ? 'building' : 'waiting';
  return readFileSync(log, 'utf8').includes('Ready in ') ? 'ready' : 'reading';
}

/** The people of a run whose tester list is not written yet: one folder each, named in persona.json. */
function folders(run: string): { id: string; name: string; folder: string }[] {
  return readdirSync(run, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(run, e.name, 'persona.json')))
    .map((e) => {
      const folder = join(run, e.name);
      const name = json<{ name?: string }>(join(folder, 'persona.json'))?.name ?? e.name;
      return { id: e.name, name, folder };
    });
}

function person(folder: string, id: string, name: string) {
  const tester = join(folder, 'tester');
  const tasks = json<Task[]>(join(tester, 'tasks.json')) ?? [];
  const gaps = json<unknown[]>(join(tester, 'gaps.json')) ?? [];
  const started = mtime(join(tester, 'brief.md'));
  const result = join(tester, 'claude.json');
  const ended = existsSync(result) && statSync(result).size > 0 ? mtime(result) : null;
  const state = ended
    ? existsSync(join(tester, 'report.md'))
      ? 'done'
      : 'stopped'
    : started
      ? 'testing'
      : prepared(folder);
  const calls: number[] = [];
  const timing = join(folder, 'timing.jsonl');
  if (existsSync(timing))
    for (const line of readFileSync(timing, 'utf8').split('\n')) {
      if (!line.includes('"ai.done"')) continue;
      try {
        const ms = (JSON.parse(line) as { ms?: unknown }).ms;
        if (typeof ms === 'number') calls.push(ms);
      } catch {
        // A line still being written.
      }
    }
  calls.sort((a, b) => a - b);
  return {
    id,
    name,
    state,
    minutes: started ? Math.round(((ended ?? Date.now()) - started) / 60_000) : null,
    quietMin: mtime(timing) ? Math.round((Date.now() - mtime(timing)!) / 60_000) : null,
    tasks,
    gaps: gaps.length,
    calls: calls.length,
    medianS: calls.length ? Math.round(calls[Math.floor(calls.length / 2)] / 100) / 10 : null,
    slowestS: calls.length ? Math.round(calls[calls.length - 1] / 1000) : null
  };
}

/** Every task of the run before, for the comparison column; null without one. */
function previousTasks(dir: string | undefined): Task[] | null {
  if (!dir || !existsSync(dir)) return null;
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .flatMap((e) => json<Task[]>(join(dir, e.name, 'tester', 'tasks.json')) ?? []);
}

/** The task count the brief asked for ("Aim for at least N different tasks"); 8 when unread. */
function target(folder: string): number {
  try {
    const m = /at least (\d+) different tasks/.exec(
      readFileSync(join(folder, 'tester', 'brief.md'), 'utf8')
    );
    return m ? Number(m[1]) : 8;
  } catch {
    return 8;
  }
}

/** Where the whole run is: each step from the files it leaves behind. */
function phase(run: string, people: ReturnType<typeof person>[]): string {
  if (existsSync(join(run, 'report.md'))) return 'done';
  if (existsSync(join(run, 'scores.md'))) return 'merging';
  if (people.some((p) => p.state === 'testing')) return 'testing';
  if (people.some((p) => p.state === 'building' || p.state === 'reading'))
    return 'building and reading';
  if (people.length && people.every((p) => p.state === 'done' || p.state === 'stopped'))
    return 'scoring';
  if (existsSync(join(run, 'run.json'))) return 'starting testers';
  return 'building and reading';
}

function data(run: string) {
  const info = json<{
    people: { id: string; name: string; folder: string }[];
    minutes?: number;
    previous?: string;
  }>(join(run, 'run.json'));
  const before = previousTasks(info?.previous);
  const people = (info?.people ?? folders(run)).map((p) => ({
    ...person(p.folder, p.id, p.name),
    target: target(p.folder)
  }));
  const all = people.flatMap((p) => p.tasks);
  const row = (list: Task[]) => {
    const done = list.filter((t) => t.verdict === 'done').length;
    const partly = list.filter((t) => t.verdict === 'partly').length;
    return {
      n: list.length,
      done,
      partly,
      wrong: list.length - done - partly,
      range: wilson(done, list.length)
    };
  };
  return {
    run,
    limit: info?.minutes ?? LIMIT_MIN,
    phase: phase(run, people),
    people,
    previous: info?.previous ?? null,
    abilities: ABILITIES.map((a) => ({
      ...a,
      ...row(all.filter((t) => t.ability === a.id)),
      before: before ? row(before.filter((t) => t.ability === a.id)) : null
    })).filter((a) => a.n > 0 || (a.before?.n ?? 0) > 0 || a.id !== 'safe'),
    overall: row(all),
    overallBefore: before ? row(before) : null
  };
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Blind run</title>
<style>
  :root { color-scheme: light dark; font: 14px/1.45 -apple-system, system-ui, sans-serif;
    --done: #16a34a; --partly: #d97706; --wrong: #dc2626; --now: #3b82f6; --line: #8884; --soft: #8882; }
  body { margin: 0; padding-block: 20px 40px; padding-inline: 28px; }
  h1 { font-size: 18px; margin: 0; }
  .muted { opacity: .65; font-size: 12px; }
  .steps { display: flex; gap: 6px; margin-block: 14px; flex-wrap: wrap; }
  .step { font-size: 12px; padding-block: 3px; padding-inline: 10px; border-radius: 99px; border: 1px solid var(--line); opacity: .55; }
  .step.past { opacity: .9; } .step.past::before { content: '✓ '; color: var(--done); }
  .step.now { opacity: 1; border-color: var(--now); background: color-mix(in srgb, var(--now) 15%, transparent); font-weight: 600; }
  .tiles { display: flex; gap: 10px; flex-wrap: wrap; margin-block-end: 18px; }
  .tile { border: 1px solid var(--line); border-radius: 10px; padding-block: 8px; padding-inline: 14px; min-inline-size: 120px; }
  .tile b { display: block; font-size: 22px; }
  .legend { display: flex; gap: 14px; font-size: 12px; margin-block-end: 8px; flex-wrap: wrap; align-items: center; }
  .sw { display: inline-block; inline-size: 12px; block-size: 12px; border-radius: 3px; vertical-align: -2px; margin-inline-end: 4px; }
  table { border-collapse: separate; border-spacing: 0; inline-size: 100%; }
  th { font-size: 11px; font-weight: 600; opacity: .7; text-align: start; padding-block: 6px; padding-inline: 6px; position: sticky; inset-block-start: 0; background: Canvas; }
  td { padding-block: 7px; padding-inline: 6px; border-block-start: 1px solid var(--line); vertical-align: middle; }
  tr.person { cursor: pointer; } tr.person:hover td { background: var(--soft); }
  .badge { font-size: 11px; padding-block: 2px; padding-inline: 8px; border-radius: 99px; white-space: nowrap; }
  .b-testing { background: color-mix(in srgb, var(--now) 20%, transparent); }
  .b-done { background: color-mix(in srgb, var(--done) 20%, transparent); }
  .b-stopped { background: color-mix(in srgb, var(--wrong) 20%, transparent); }
  .b-building, .b-reading, .b-waiting { background: var(--soft); }
  .b-ready { background: color-mix(in srgb, var(--done) 12%, transparent); }
  .meter { block-size: 8px; border-radius: 4px; background: var(--soft); overflow: hidden; display: flex; min-inline-size: 90px; }
  .meter span { display: block; }
  .cell { display: inline-flex; gap: 2px; min-inline-size: 26px; }
  .dot { inline-size: 14px; block-size: 14px; border-radius: 3px; display: inline-block; }
  .none { border: 1.5px dashed var(--line); box-sizing: border-box; }
  .d { background: var(--done); } .p { background: var(--partly); } .w { background: var(--wrong); } .t { background: var(--now); }
  .warn { color: var(--wrong); font-weight: 600; }
  .tasks td { background: var(--soft); font-size: 12px; }
  .tasks ol { margin: 0; padding-inline-start: 20px; }
  .tasks li { margin-block: 2px; }
  .v { font-weight: 600; } .v-done { color: var(--done); } .v-partly { color: var(--partly); } .v-wrong, .v-not { color: var(--wrong); }
  .next { color: var(--now); font-style: italic; }
  .abil td, .abil th { border: none; padding-block: 3px; }
  details { margin-block-start: 22px; }
</style></head><body>
<h1>Blind run</h1><div class="muted" id="sub"></div>
<div class="steps" id="steps"></div>
<div class="tiles" id="tiles"></div>
<div class="legend">
  <span><span class="sw d"></span>done</span><span><span class="sw p"></span>partly</span>
  <span><span class="sw w"></span>wrong or not possible</span><span><span class="sw none"></span>not tried yet</span>
  <span><span class="sw t"></span>time used</span><span class="muted">Click a person to see their tasks.</span>
</div>
<table><thead id="head"></thead><tbody id="rows"></tbody></table>
<details open><summary><b>Pass rate by ability</b></summary><table class="abil" id="abil"></table></details>
<script>
const PHASES = ['building and reading', 'starting testers', 'testing', 'scoring', 'merging', 'done'];
const open = new Set();
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const kind = (v) => v === 'done' ? 'd' : v === 'partly' ? 'p' : 'w';
const word = (v) => v === 'done' ? 'done' : v === 'partly' ? 'partly' : v === 'not possible' ? 'not possible' : 'wrong';
let last;
function toggle(id) { open.has(id) ? open.delete(id) : open.add(id); draw(last); }
document.addEventListener('click', (e) => { const r = e.target.closest('tr.person'); if (r) toggle(r.dataset.id); });
function draw(d) {
  last = d;
  const testing = d.people.filter(p => p.state === 'testing').length;
  const finished = d.people.filter(p => p.state === 'done' || p.state === 'stopped').length;
  document.getElementById('sub').textContent = d.run + ' · updated ' + new Date().toLocaleTimeString();
  const at = PHASES.indexOf(d.phase);
  document.getElementById('steps').innerHTML = PHASES.map((s, i) =>
    '<span class="step ' + (i < at ? 'past' : i === at ? 'now' : '') + '">' + s + '</span>').join('');
  const o = d.overall;
  const tile = (n, l) => '<div class="tile"><b>' + n + '</b><span class="muted">' + l + '</span></div>';
  document.getElementById('tiles').innerHTML =
    tile(finished + ' / ' + d.people.length, 'testers finished') + tile(testing, 'testing now') +
    tile(o.n, 'tasks saved') + tile('<span style="color:var(--done)">' + o.done + '</span>', 'done') +
    tile('<span style="color:var(--partly)">' + o.partly + '</span>', 'partly') +
    tile('<span style="color:var(--wrong)">' + o.wrong + '</span>', 'wrong') +
    tile(o.n ? pct(o.done, o.n) + '%' : '-', 'pass rate' + (o.range ? ' (' + o.range[0] + ' to ' + o.range[1] + '%)' : '')) +
    (d.overallBefore && d.overallBefore.n ? tile(pct(d.overallBefore.done, d.overallBefore.n) + '%', 'last run (' + d.overallBefore.n + ' tasks)') : '');
  document.getElementById('head').innerHTML = '<tr><th>Person</th><th>State</th><th>Time</th><th>Tasks</th>' +
    d.abilities.map(a => '<th title="' + esc(a.label) + '">' + a.id + '</th>').join('') + '<th>Uuli speed</th></tr>';
  document.getElementById('rows').innerHTML = d.people.map(p => {
    const n = p.tasks.length;
    const time = Math.min(100, pct(p.minutes ?? 0, d.limit));
    const quiet = p.state === 'testing' && p.quietMin !== null && p.quietMin >= 10;
    const cells = d.abilities.map(a => {
      const ts = p.tasks.filter(t => t.ability === a.id);
      return '<td><span class="cell">' + (ts.length ? ts.map(t => '<span class="dot ' + kind(t.verdict) + '" title="' + esc(word(t.verdict) + ': ' + t.task) + '"></span>').join('')
        : '<span class="dot none" title="not tried yet"></span>') + '</span></td>';
    }).join('');
    const left = Math.max(0, p.target - n);
    const tasksCell = '<b>' + n + '</b> <span class="muted">of ' + p.target + (left && p.state === 'testing' ? ', ' + left + ' to go' : '') + '</span>' +
      '<div class="meter" title="done, partly, wrong"><span class="d" style="inline-size:' + pct(p.tasks.filter(t => t.verdict === 'done').length, Math.max(n, p.target)) +
      '%"></span><span class="p" style="inline-size:' + pct(p.tasks.filter(t => t.verdict === 'partly').length, Math.max(n, p.target)) +
      '%"></span><span class="w" style="inline-size:' + pct(p.tasks.filter(t => t.verdict !== 'done' && t.verdict !== 'partly').length, Math.max(n, p.target)) + '%"></span></div>';
    let html = '<tr class="person" data-id="' + p.id + '"><td><b>' + esc(p.name) + '</b></td>' +
      '<td><span class="badge b-' + p.state + '">' + p.state + '</span>' + (quiet ? '<div class="warn">quiet ' + p.quietMin + ' min</div>' : '') + '</td>' +
      '<td>' + (p.minutes ?? 0) + ' / ' + d.limit + ' min<div class="meter"><span class="t" style="inline-size:' + time + '%"></span></div></td>' +
      '<td>' + tasksCell + '</td>' + cells +
      '<td class="muted">' + (p.calls ? p.calls + ' calls, ~' + p.medianS + ' s, max ' + p.slowestS + ' s' : '-') + '</td></tr>';
    if (open.has(p.id))
      html += '<tr class="tasks"><td colspan="' + (5 + d.abilities.length) + '"><ol>' +
        p.tasks.map(t => '<li><span class="v v-' + word(t.verdict).split(' ')[0] + '">' + word(t.verdict) + '</span> · <b>' + esc(t.ability) + '</b> · ' + esc(t.task) + '</li>').join('') +
        (p.state === 'testing' ? '<li class="next">working on task ' + (n + 1) + '…</li>' : '') +
        '</ol>' + (p.gaps ? '<div class="muted">' + p.gaps + ' gaps reported</div>' : '') + '</td></tr>';
    return html;
  }).join('');
  const rng = (r) => r ? r[0] + ' to ' + r[1] + '%' : 'too few';
  const before = (a) => {
    const b = a.before;
    if (!b || !b.n) return '<td class="muted">new</td><td></td>';
    const was = pct(b.done, b.n);
    if (!a.n) return '<td>' + was + '% of ' + b.n + '</td><td></td>';
    const diff = pct(a.done, a.n) - was;
    const overlap = a.range && b.range && a.range[0] <= b.range[1] && b.range[0] <= a.range[1];
    const col = overlap ? '' : diff > 0 ? 'color:var(--done)' : 'color:var(--wrong)';
    return '<td>' + was + '% of ' + b.n + '</td><td style="' + col + '">' + (diff > 0 ? '+' : '') + diff + (overlap ? ' (noise)' : '') + '</td>';
  };
  document.getElementById('abil').innerHTML =
    '<tr><th>Ability</th><th>Tried</th><th></th><th>Pass rate</th><th>95% range</th><th>Last run</th><th>Change</th></tr>' +
    d.abilities.map(a => '<tr><td>' + esc(a.label) + '</td><td>' + a.n + '</td><td style="min-inline-size:160px"><div class="meter"><span class="d" style="inline-size:' +
      pct(a.done, a.n) + '%"></span><span class="p" style="inline-size:' + pct(a.partly, a.n) + '%"></span><span class="w" style="inline-size:' + pct(a.wrong, a.n) +
      '%"></span></div></td><td>' + (a.n ? pct(a.done, a.n) + '%' : '-') + '</td><td>' + (a.n ? rng(a.range) : '') + '</td>' + before(a) + '</tr>').join('');
}
async function tick() { try { draw(await (await fetch('data')).json()); } catch {} }
tick(); setInterval(tick, 5000);
</script></body></html>`;

const run = values.run ?? newestRun();
const port = Number(values.port);
createServer((req, res) => {
  if (req.url === '/data') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data(values.run ?? newestRun())));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
}).listen(port, '127.0.0.1', () => console.log(`blind watch: ${run} on http://127.0.0.1:${port}/`));
