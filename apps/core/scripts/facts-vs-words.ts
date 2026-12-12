// The facts-from-the-Mac test: for every coming, owe and app-time golden of each persona, the
// answer Uuli writes on the Mac with no AI (`templateAnswer`), scored by the golden's own expect
// phrases, never phrases and checks, beside the AI's answer as a judged run scored it. The table
// is for the owner to decide whether such questions need the AI at all. No AI call is made.
//
//   UULI_SANDBOX=1 node scripts/facts-vs-words.ts --no-ai
//   UULI_SANDBOX=1 node scripts/facts-vs-words.ts --judged <file>
//
// --no-ai leaves the AI column empty. --judged fills it from a file holding what a judged run
// printed (`npm run eval -w @uuli/core -- --judge --zone UTC`): each case's statements the judge
// passed, of all it judged. That run asks the AI, so it is run on its own, never from here.
//
// As the eval does, the parent builds each persona into a temp folder and runs one child per
// persona (`node scripts/facts-vs-words.ts --child <folder>`), since memory keeps one database per
// process, both on the eval's pinned clock in UTC. The child prepares the persona in its two
// passes, loads its app time, writes each case's template answer and its score to
// <folder>/templates.json (a list check reads the list as each screen shows it, as the eval's
// does), and the parent prints one markdown table row per case to stdout and
// each template answer to stderr. It exits 1 when a case has no template answer, a persona's run
// failed, or the judged file holds no judged case.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { personaFolder } from '../src/lib/server/evals/build-folder.ts';
import {
  readGolden,
  SURFACE_VIA,
  WRITE_VIA,
  type GoldenCase
} from '../src/lib/server/evals/golden.ts';
import { scoreCase, type CaseResult, type RunDays } from '../src/lib/server/evals/score.ts';
import { childHome } from './child-home.ts';
import { PERSONAS, runPersona } from './trace-persona.ts';

/** One case as the child scored its template answer. */
interface Templated {
  id: string;
  kind: GoldenCase['kind'];
  via: GoldenCase['via'] | null;
  /** Null when the Mac had nothing to say for it. */
  text: string | null;
  result: CaseResult;
}

/** A case's judged statements: how many the judge passed, of how many. */
interface Judged {
  passed: number;
  of: number;
}

const USAGE = [
  'Usage: UULI_SANDBOX=1 node scripts/facts-vs-words.ts --no-ai',
  '       UULI_SANDBOX=1 node scripts/facts-vs-words.ts --judged <saved output of a judged eval run>'
].join('\n');
const usage = (): never => {
  console.error(USAGE);
  process.exit(1);
};
const { values: opts } = (() => {
  try {
    return parseArgs({
      options: {
        child: { type: 'string' },
        'no-ai': { type: 'boolean', default: false },
        judged: { type: 'string' }
      }
    });
  } catch {
    return usage();
  }
})();
if (opts.child !== undefined) await child(opts.child);
else {
  // One of the two, so a table with an empty AI column is always asked for by name.
  if (opts['no-ai'] === (opts.judged !== undefined)) usage();
  await parent(opts.judged === undefined ? null : readJudged(readFileSync(opts.judged, 'utf8')));
}

/**
 * Each persona's judged cases by id, from what a judged eval run printed: a persona's block opens
 * with "<persona>, judged by", each case is its id on a line of its own after two spaces, and each
 * statement a "pass:" or "FAIL:" line after four (a source check's line, which ends "on the sources
 * the answer showed", is no statement and is skipped). Any line that starts without a space closes the
 * block. Throws when the text holds no judged case.
 */
function readJudged(text: string): Map<string, Map<string, Judged>> {
  const judged = new Map<string, Map<string, Judged>>();
  let persona: Map<string, Judged> | null = null;
  let current: Judged | null = null;
  for (const line of text.split('\n')) {
    const opens = /^(\S+), judged by /.exec(line);
    if (opens) {
      persona = new Map();
      judged.set(opens[1], persona);
      current = null;
    } else if (!line.startsWith(' ')) persona = current = null;
    else if (!persona) continue;
    else if (/^ {4}(pass|FAIL): /.test(line) && current) {
      // A source check is not a judged statement.
      if (line.endsWith(', on the sources the answer showed')) continue;
      current.of += 1;
      if (line.startsWith('    pass: ')) current.passed += 1;
    } else if (/^ {2}\S/.test(line)) {
      current = { passed: 0, of: 0 };
      persona.set(line.trim(), current);
    }
  }
  if (![...judged.values()].some((cases) => cases.size))
    throw new Error('The judged file holds no judged case: give the output of a judged eval run.');
  return judged;
}

async function parent(judged: Map<string, Map<string, Judged>> | null): Promise<never> {
  const files = readdirSync(PERSONAS)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const rows: string[] = [];
  let cases = 0;
  let whole = 0;
  let missing = 0;
  const failed: string[] = [];
  for (const file of files) {
    const name = file.replace(/\.json$/, '');
    const out = personaFolder();
    const done = await templatesInChild(join(PERSONAS, file), out);
    if (!done) {
      failed.push(name);
      console.error(`${name}: the run failed. Its folder is kept for a look: ${out}`);
      continue;
    }
    rmSync(out, { recursive: true, force: true });
    for (const t of done) {
      cases += 1;
      const failing = [
        ...t.result.missed,
        ...t.result.leaked.map((p) => `said "${p}"`),
        ...Object.entries(t.result.checks ?? {})
          .filter(([, ok]) => !ok)
          .map(([id]) => id)
      ];
      const checks = Object.values(t.result.checks ?? {});
      const met = t.result.found.length + checks.filter(Boolean).length;
      const all = t.result.found.length + t.result.missed.length + checks.length;
      if (t.text === null) missing += 1;
      else if (!failing.length) whole += 1;
      const template =
        t.text === null
          ? 'no answer'
          : `${met} of ${all}${t.result.leaked.length ? ', leaked' : ''}`;
      const ai = !judged ? '' : aiCell(judged.get(name)?.get(t.id));
      rows.push(
        `| ${name} | ${t.id} | ${t.kind} | ${t.via ?? 'chat'} | ${template} | ${failing.join('; ')} | ${ai} |`
      );
      console.error(`${name} ${t.id}:\n${t.text ?? '(no template answer)'}\n`);
    }
  }
  console.log(
    '| Persona | Case | Kind | Asked through | Template: phrases and checks met | Template misses | AI: judged statements passed |'
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const row of rows) console.log(row);
  console.log(
    `\n${cases} cases: the template answer meets every phrase and check of ${whole}, has no answer for ${missing}.`
  );
  if (failed.length) console.error(`Failed: ${failed.join(', ')}.`);
  process.exit(failed.length || missing || !cases ? 1 : 0);
}

/** The AI column for one case of a judged run. */
function aiCell(j: Judged | undefined): string {
  if (!j) return 'not in the judged run';
  return j.of ? `${j.passed} of ${j.of}` : 'no statements';
}

/** Builds one persona and writes its template answers in its own process. Null when either fails. */
async function templatesInChild(persona: string, out: string): Promise<Templated[] | null> {
  // On the eval's clock in UTC, sandboxed.
  if (!(await runPersona({ persona, work: out, child: [import.meta.filename, '--child', out] })))
    return null;
  const file = join(out, 'templates.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Templated[]) : null;
}

async function child(out: string): Promise<never> {
  if (!existsSync(join(out, 'persona.json'))) usage();
  // Before any import that reaches memory or the home readers.
  childHome(out);

  const persona: unknown = JSON.parse(readFileSync(join(out, 'persona.json'), 'utf8'));
  const { preparePersona } = await import('../src/lib/server/evals/persona.ts');
  const { caseList, loadAppTime, runChecks, withCare } =
    await import('../src/lib/server/evals/cases.ts');
  const { hasTemplate, templateAnswer } = await import('../src/lib/server/evals/template.ts');

  const { now } = await preparePersona(out, { agent: false });
  const days: RunDays = { now, appTimeFrom: await loadAppTime(out) };
  const done: Templated[] = [];
  // A case asked through a tool that changes the list is a write, not a read: its exit carries only
  // Uuli's own words, so it has no template to compare. A case asked through a screen or a request
  // Uuli builds (Home, Your list, the menu bar, the panel, the Mirror, the reveal) is scored on
  // what that surface shows, not on an answer to a question, so a template has nothing to stand
  // beside either.
  const skipped: readonly unknown[] = [...WRITE_VIA, ...SURFACE_VIA];
  for (const c of readGolden(persona).filter(
    (c) => hasTemplate(c.kind) && !skipped.includes(c.via)
  )) {
    // Asked as the eval asks it: with the care the case adds there, then removed.
    await withCare(c, async () => {
      const text = await templateAnswer(c, now);
      const said = text ?? '';
      const result = scoreCase(c, {
        evidence: said.split('\n').map((line) => ({ text: line, cite: 'template' })),
        withheld: []
      });
      // A check reads the answer as it reads a chat's prompt, and a list check the list as each
      // screen shows it, as the eval reads both. A template shows no sources.
      if (c.checks)
        result.checks = runChecks(
          { prompt: said, shown: null, list: await caseList(c, now) },
          c.checks,
          days
        );
      done.push({ id: c.id, kind: c.kind, via: c.via ?? null, text, result });
    });
  }
  writeFileSync(join(out, 'templates.json'), JSON.stringify(done));
  process.exit(0);
}
