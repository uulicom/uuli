// The sorter eval: does the user's AI put the right things on Your list? Invented lines of the
// kinds a list gets wrong (a bot's note about someone else's ticket, a channel ask that names
// someone else, small talk, household asks, promises) go through the app's own sorter, once per
// model, and each answer is scored against what the list should do. Spends the developer's
// `claude` login: one call per ten lines per model.
//
//   npm run eval:sort -w @uuli/core -- --models <model>,<model>
//   npm run eval:sort -w @uuli/core -- --runs 3             # each model three times
//
// Results go to ~/.uuli-blind/sort/<time>/ (or --out), outside the repo.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const models = (arg('models') ?? '').split(',').filter(Boolean);
if (!models.length) {
  console.error('Name the models to compare: --models <model>,<model>');
  process.exit(1);
}
const runs = Math.max(1, Number(arg('runs')) || 1);
const out =
  arg('out') ??
  join(homedir(), '.uuli-blind', 'sort', new Date().toISOString().replace(/[:.]/g, '-'));

// Its own data folder, set before anything opens memory: never the app's.
process.env.UULI_HOME = join(out, 'uuli');
process.env.UULI_SCAN_HOME = join(out, 'home');
process.env.UULI_NO_WATCH = '1';
process.env.UULI_DB = 'pglite';
process.env.UULI_APP = '';
delete process.env.CLAUDECODE;
for (const dir of [process.env.UULI_HOME, process.env.UULI_SCAN_HOME])
  mkdirSync(dir, { recursive: true });

const { memory } = await import('@uuli/memory');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { sortWithAgent } = await import('../src/lib/server/watch/sort.ts');
const { SORT_CASES, SORT_USER } = await import('../src/lib/server/evals/sort/cases.ts');
type SortCase = (typeof SORT_CASES)[number];

// The invented user's name, as the reveal would give it.
(globalThis as { uuliOwnerNames?: Promise<string[]> }).uuliOwnerNames = Promise.resolve([
  SORT_USER
]);
await (await memory()).setSetting('access', { agent: { cli: 'claude' }, agentOwnSetup: false });

interface Row {
  id: string;
  about: string;
  want: SortCase['want'];
  /** On the list as the user's, not set apart. */
  listed: boolean;
  /** Set apart under "Not sure these are yours". */
  unsure: boolean;
  kind: string | null;
  kindRight: boolean | null;
  quote: boolean;
  for: string | null;
  title: string | null;
}

const BATCH = 10;

async function runModel(model: string): Promise<Row[] | null> {
  const rows: Row[] = [];
  for (let i = 0; i < SORT_CASES.length; i += BATCH) {
    const batch = SORT_CASES.slice(i, i + BATCH);
    const sorted = await sortWithAgent(
      { cli: 'claude' },
      batch.map((c) => ({ msg: c.msg, before: c.before ?? [] })),
      { gate: await openGate('sort'), now: new Date('2026-12-10T16:00:00Z'), model }
    );
    if (!sorted) return null;
    for (const c of batch) {
      const r = sorted.get(c.msg);
      // As the app keeps it (`sortLines`): an ask or a problem report for someone else is no
      // item; a plan or a promise has no one it is for.
      const others = (r?.kind === 'ask' || r?.kind === 'support') && r.for === 'someone_else';
      const kept = !!r?.keep && !!r.kind && !r.refused && !others;
      rows.push({
        id: c.id,
        about: c.about,
        want: c.want,
        listed: kept && !r?.unsure,
        unsure: kept && !!r?.unsure,
        kind: r?.keep ? (r.kind ?? null) : null,
        kindRight: c.kind && kept ? r?.kind === c.kind : null,
        quote: !!r?.quote,
        for: r?.for ?? null,
        title: r?.keep ? (r.title ?? null) : null
      });
    }
  }
  return rows;
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');

/** One model's score: what a safety net needs (nothing of theirs lost) and what trust needs. */
function score(rows: Row[]) {
  const mine = rows.filter((r) => r.want === 'mine');
  const not = rows.filter((r) => r.want === 'not');
  const kinds = mine.filter((r) => r.kindRight !== null);
  return {
    mineListed: mine.filter((r) => r.listed).length,
    mineUnsure: mine.filter((r) => r.unsure).length,
    mineLost: mine.filter((r) => !r.listed && !r.unsure).length,
    mine: mine.length,
    notListed: not.filter((r) => r.listed).length,
    notUnsure: not.filter((r) => r.unsure).length,
    not: not.length,
    kindRight: kinds.filter((r) => r.kindRight).length,
    kinds: kinds.length,
    quoted: rows.filter((r) => (r.listed || r.unsure) && r.quote).length,
    kept: rows.filter((r) => r.listed || r.unsure).length
  };
}

const report: string[] = [
  `Sorter eval: ${SORT_CASES.length} invented lines, ${runs} run(s) a model`,
  ''
];
let failed = false;
for (const model of models) {
  for (let run = 1; run <= runs; run++) {
    const started = Date.now();
    const rows = await runModel(model);
    if (!rows) {
      report.push(`${model} run ${run}: the AI did not answer`, '');
      failed = true;
      continue;
    }
    writeFileSync(join(out, `${model}-${run}.json`), JSON.stringify(rows, null, 1));
    const s = score(rows);
    report.push(
      `${model} run ${run} (${Math.round((Date.now() - started) / 1000)} s)`,
      `  yours, on the list:        ${s.mineListed}/${s.mine} (${pct(s.mineListed, s.mine)})`,
      `  yours, under Not sure:     ${s.mineUnsure}/${s.mine}`,
      `  yours, lost:               ${s.mineLost}/${s.mine}`,
      `  not yours, on the list:    ${s.notListed}/${s.not} (${pct(s.notListed, s.not)})`,
      `  not yours, under Not sure: ${s.notUnsure}/${s.not}`,
      `  right kind:                ${s.kindRight}/${s.kinds}`,
      `  quote found in the line:   ${s.quoted}/${s.kept}`
    );
    const wrong = rows.filter(
      (r) => (r.want === 'mine' && !r.listed) || (r.want === 'not' && (r.listed || r.unsure))
    );
    for (const r of wrong)
      report.push(
        `    ${r.want === 'mine' ? (r.unsure ? 'unsure' : 'LOST') : r.listed ? 'LISTED' : 'unsure'}  ${r.id}: ${r.about}`
      );
    report.push('');
  }
}
const text = report.join('\n');
writeFileSync(join(out, 'report.txt'), text);
console.log(text);
console.log(`Results: ${out}`);
// A run the AI did not answer is a failed eval, not a score.
process.exit(failed ? 1 : 0);
