// Not part of the app: in a chat of several turns, which of recall's sections does the prompt hold,
// which does the question need, which did the budget cut, and did what the earlier turns named (a
// period, a day, a subject) reach the prompt? No AI call. Builds each persona as the eval does,
// then for every trace question with a `carry` list builds the chat's prompt (`chatPrompt`, its
// earlier turns answered "Okay, go on.") and compares it with recall's sections for the same
// question at 1,000,000 chars.
//
//   UULI_SANDBOX=1 node scripts/trace-sections.ts <out folder> [--persona <id>]...
//
// A section is a block of the prompt headed by one of recall's headings, read up to the
// conversation, so a phrase found only in the earlier turns' own words never counts as carried. The
// chat numbers its lines ("[3] ...") and the recall it is compared with does not, so a line is
// matched by its text after the number. A carried phrase is checked three ways: in the chat's
// sections, in the sections of the same question asked with no earlier turns (there without being
// carried), and in the sections of any earlier turn asked alone (reachable at all: a carry check
// that is never reachable is vacuous). It exits 1 when a persona's run failed or no question had a
// carry list, so a run that measured nothing never reads as a pass.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { personaFolder } from '../src/lib/server/evals/build-folder.ts';
import {
  has,
  history,
  needLabel,
  openPersona,
  PERSONAS,
  readTrace,
  runPersona,
  type Need,
  type TraceCase
} from './trace-persona.ts';

const USAGE =
  'Usage: UULI_SANDBOX=1 node scripts/trace-sections.ts <out folder> [--persona <id>]...';
const usage = (): never => {
  console.error(USAGE);
  process.exit(1);
};
const { values: o, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        persona: { type: 'string', multiple: true },
        child: { type: 'string' }
      }
    });
  } catch {
    return usage();
  }
})();
const out = positionals[0] ?? usage();

/** Recall at a size nothing it holds can fill, so nothing is cut. */
const BIG = 1_000_000;
const NUMBER = /^\[\d+\] /;

/**
 * The text's recall sections, heading to lines, each line without its number. The gate joins the
 * prompt's parts with a blank line and writes a headed part as its heading and a colon, then its
 * lines; reading stops at the conversation or the question.
 */
function sectionsOf(
  text: string,
  headings: ReadonlySet<string>,
  stop: string
): Map<string, string[]> {
  const got = new Map<string, string[]>();
  for (const block of text.split('\n\n')) {
    const [first, ...lines] = block.split('\n');
    if (first === `${stop}:` || first.startsWith('Question: ')) break;
    const head = first.endsWith(':') ? first.slice(0, -1) : null;
    if (head !== null && headings.has(head))
      got.set(
        head,
        lines.map((l) => l.replace(NUMBER, ''))
      );
  }
  return got;
}
const sectionText = (s: Map<string, string[]>) =>
  [...s].map(([head, lines]) => [`${head}:`, ...lines].join('\n')).join('\n\n');
/** The sections whose heading or lines hold `n`. */
const holding = (s: Map<string, string[]>, n: Need) =>
  [...s].filter(([head, lines]) => has([`${head}:`, ...lines].join('\n'), n)).map(([head]) => head);

interface CaseRow {
  id: string;
  kind: string;
  turns: number;
  ask: string;
  file: string;
  budget: number;
  /** Characters of the prompt's section lines, without their numbers, as the budget counts them. */
  sectionChars: number;
  /**
   * Per heading: lines recall gives at 1,000,000, how many of them the prompt holds, and the
   * prompt's lines that are not among them (the chat's recall and the big one disagree).
   */
  sections: { head: string; inBig: number; kept: number; extra: number }[];
  needs: { need: string; inPrompt: boolean; sectionsInBig: string[] }[];
  carry: { phrase: string; inPrompt: boolean; withoutTurns: boolean; reachable: boolean }[];
}

interface PersonaResult {
  persona: string;
  now: string;
  rows: CaseRow[];
}

async function child(work: string): Promise<never> {
  const p = await openPersona(work);
  const { chatPrompt } = await import('../src/lib/server/ask.ts');
  const { fitHistory, historyBudget } = await import('../src/lib/server/chat-window.ts');
  const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
  const { HEADINGS } = await import('../src/lib/server/recall/prompt.ts');
  const headings: ReadonlySet<string> = new Set(Object.values(HEADINGS));
  // The conversation part's heading, as a chat writes it: reading stops there.
  const CONVERSATION = 'The conversation so far';
  const sections = (text: string) => sectionsOf(text, headings, CONVERSATION);
  const prompt = async (question: string, turns: string[]) =>
    (await chatPrompt({ question, history: history(turns) })).text;
  /**
   * The user lines a chat asks recall beside the question, newest first. A chat sends the turns
   * within the smallest default window; a trace chat that does not fit would make the big recall ask other lines
   * than the chat's, so it fails the run instead.
   */
  const earlierLines = (q: TraceCase): string[] => {
    const said = history(q.turns);
    if (
      fitHistory(said, historyBudget({ cli: 'codex' }, { question: q.ask })).length !== said.length
    )
      throw new Error(`${q.id}: its turns do not fit the chat's history, so recall's would differ`);
    return [...q.turns].reverse();
  };

  const id = (p.persona as { id?: unknown }).id;
  const persona = typeof id === 'string' ? id : 'unnamed';
  const rows: CaseRow[] = [];
  for (const q of readTrace(p.persona).filter((x) => x.carry)) {
    const text = await prompt(q.ask, q.turns);
    const file = join(out, `${q.id}__chat.txt`);
    writeFileSync(file, text);
    const got = sections(text);
    const big = sections(
      await p.recalled(
        { question: q.ask, purpose: 'chat', withText: true, earlier: earlierLines(q) },
        BIG
      )
    );
    const alone = sectionText(sections(await prompt(q.ask, [])));
    const earlier: string[] = [];
    for (const t of new Set(q.turns)) earlier.push(sectionText(sections(await prompt(t, []))));
    const heads = [...new Set([...got.keys(), ...big.keys()])];
    const row: CaseRow = {
      id: q.id,
      kind: q.kind,
      turns: q.turns.length,
      ask: q.ask,
      file,
      budget: RECALL_BUDGET.chat,
      sectionChars: [...got.values()].flat().reduce((n, l) => n + l.length, 0),
      sections: heads.map((head) => {
        const mine = got.get(head) ?? [];
        const all = new Set(big.get(head) ?? []);
        return {
          head,
          inBig: all.size,
          kept: [...all].filter((l) => mine.includes(l)).length,
          extra: mine.filter((l) => !all.has(l)).length
        };
      }),
      needs: q.need.map((n) => ({
        need: needLabel(n),
        inPrompt: has(text, n),
        sectionsInBig: holding(big, n)
      })),
      carry: (q.carry ?? []).map((n) => ({
        phrase: needLabel(n),
        inPrompt: has(sectionText(got), n),
        withoutTurns: has(alone, n),
        reachable: earlier.some((t) => has(t, n))
      }))
    };
    rows.push(row);
    const cut = row.sections.filter((s) => s.kept < s.inBig).map((s) => s.head);
    console.log(
      `${persona} ${q.id}: ${got.size} sections, ${row.sectionChars} chars; needs ${row.needs.filter((n) => n.inPrompt).length}/${row.needs.length}; carried ${row.carry.filter((c) => c.inPrompt).length}/${row.carry.length}; cut ${cut.join(', ') || 'none'}`
    );
  }
  const result: PersonaResult = { persona, now: p.now.toISOString(), rows };
  writeFileSync(join(out, 'results.json'), JSON.stringify(result, null, 2));
  process.exit(0);
}

/** How many of `xs` meet `ok`, of all. */
const tally = <T>(xs: T[], ok: (x: T) => boolean) => ({
  met: xs.filter(ok).length,
  of: xs.length
});

/** One table over every persona's results, with the needs and carried phrases met in all. */
function table(ids: string[], results: PersonaResult[]): string {
  const yes = (b: boolean) => (b ? 'yes' : 'no');
  const lines = [
    '# Recall sections in multi-turn chats',
    '',
    `Made by: UULI_SANDBOX=1 node apps/core/scripts/trace-sections.ts ${out}${ids.map((i) => ` --persona ${i}`).join('')}`,
    '',
    'Sections: heading kept/n, of the n lines recall gives at 1,000,000 the prompt holds kept; "+e" marks e prompt lines not among them (the chat\'s recall and the big one disagree). Cut: a section the prompt holds fewer of the n lines of (0/n: cut whole). Needs: each phrase, whether the prompt holds it, and the sections that hold it at 1,000,000 ("not in recall" when none). Carry: each phrase the earlier turns named: in the chat\'s sections / in the sections of the question asked with no earlier turns / reachable when an earlier turn is asked alone.',
    '',
    '| persona | case | kind | turns | section chars / budget | sections in prompt | cut by budget | needs (in prompt; sections at 1,000,000) | carry (chat / no turns / reachable) |',
    '|---|---|---|---|---|---|---|---|---|'
  ];
  for (const r of results)
    for (const c of r.rows)
      lines.push(
        [
          '',
          r.persona,
          c.id,
          c.kind,
          c.turns,
          `${c.sectionChars} / ${c.budget}`,
          c.sections
            .filter((s) => s.kept || s.extra)
            .map((s) => `${s.head} ${s.kept}/${s.inBig}${s.extra ? ` +${s.extra}` : ''}`)
            .join('; '),
          c.sections
            .filter((s) => s.kept < s.inBig)
            .map((s) => `${s.head} ${s.kept}/${s.inBig}`)
            .join('; ') || 'none',
          c.needs
            .map(
              (n) =>
                `"${n.need}" ${yes(n.inPrompt)}; ${n.sectionsInBig.join(', ') || 'not in recall'}`
            )
            .join(' / '),
          c.carry
            .map(
              (x) => `"${x.phrase}" ${yes(x.inPrompt)}/${yes(x.withoutTurns)}/${yes(x.reachable)}`
            )
            .join('; '),
          ''
        ]
          .join(' | ')
          .trim()
      );
  const rows = results.flatMap((r) => r.rows);
  const needs = tally(
    rows.flatMap((c) => c.needs),
    (n) => n.inPrompt
  );
  const carried = tally(
    rows.flatMap((c) => c.carry),
    (x) => x.inPrompt
  );
  lines.push(
    '',
    `In all: ${rows.length} cases; needs in the prompt ${needs.met} of ${needs.of}; carried phrases in its sections ${carried.met} of ${carried.of}.`,
    ''
  );
  return lines.join('\n');
}

async function parent(): Promise<never> {
  const ids =
    o.persona ??
    readdirSync(PERSONAS)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''))
      .sort();
  const results: PersonaResult[] = [];
  const failed: string[] = [];
  for (const id of ids) {
    const work = personaFolder();
    const dest = join(out, id);
    mkdirSync(dest, { recursive: true });
    const ran = await runPersona({
      persona: join(PERSONAS, `${id}.json`),
      work,
      child: [import.meta.filename, dest, '--child', work]
    });
    if (!ran) {
      failed.push(id);
      console.error(`${id}: the run failed. Its folder is kept for a look: ${work}`);
      continue;
    }
    rmSync(work, { recursive: true, force: true });
    results.push(JSON.parse(readFileSync(join(dest, 'results.json'), 'utf8')) as PersonaResult);
  }
  const text = table(ids, results);
  writeFileSync(join(out, 'table.md'), text);
  console.log(`\n${text}`);
  const cases = results.reduce((n, r) => n + r.rows.length, 0);
  if (failed.length) console.error(`Failed: ${failed.join(', ')}.`);
  if (!cases) console.error('No trace question has a carry list: nothing was measured.');
  process.exit(failed.length || !cases ? 1 : 0);
}

// Last, so every module-level helper above is defined before the run starts.
if (o.child !== undefined) await child(o.child);
else await parent();
