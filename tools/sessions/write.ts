// Writes invented, labelled lines a person types to their AI while working with it, with the end
// of the AI's reply before each (or none, the way a prompt history keeps a line), 60 per call.
// node write.ts <from> <to> [parallel]   One file per batch in work/written/; a rerun skips what is done.
// Every person, project and line is made up; no one's real session is in a prompt or a file.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { claude } from '../reactions/write.ts';
import { KIND_NAMES, RULES } from './library.ts';

export const AREAS = [
  'building a feature in a web app',
  'debugging a failing test or a crash',
  'code review and refactoring',
  'deploys, servers, cloud bills and infrastructure',
  'data analysis in SQL, Python or a spreadsheet',
  'writing documentation or a technical blog post',
  'drafting emails and messages to colleagues and clients',
  'marketing copy, landing pages and social posts',
  'slide decks and presentations',
  'visual and interface design, mockups and icons',
  'product planning: specs, roadmaps, priorities',
  'research: reading papers, comparing sources, summaries',
  'learning a new subject from scratch (statistics, a language, chemistry, music theory)',
  'personal finance, budgets and tax questions',
  'contracts, terms and legal questions for a small business',
  'job search: a resume, cover letters, interview practice',
  'teaching: lesson plans, quizzes, grading rubrics',
  'academic writing: a thesis chapter, an abstract, citations',
  'running a small business: invoices, scheduling, customer replies',
  'machine learning experiments and model training',
  'trip planning, meal plans and home admin',
  'a hobby project: a game mod, a home automation, a 3D print',
  'video and podcast production: scripts, edits, show notes',
  'customer support: replies, macros, a help center',
  'hiring: job posts, interview questions, offer letters'
];

export const STYLES = [
  'terse: lowercase, few words, the odd typo',
  'full, polite sentences',
  'dictated by voice: run-on sentences, filler like "okay so" and "um", words the dictation got slightly wrong, little punctuation',
  'blunt and in a hurry',
  'written by someone whose first language is not English',
  'long messages that answer several things at once, sometimes numbered'
];

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          before: { type: 'string' },
          text: { type: 'string' },
          kinds: { type: 'array', items: { type: 'string', enum: KIND_NAMES } }
        },
        required: ['before', 'text', 'kinds']
      }
    }
  },
  required: ['items']
};

const dir = new URL('./work/written/', import.meta.url).pathname;
/**
 * Round 2 (2026-11-28): short lines, which round 1 had too few of. `ROUND=2 node write.ts 0 20 8`.
 * Round 3: long working lines, mostly none, so plain requests stop reading as rules. `ROUND=3 … 0 30 8`.
 */
export const ROUND = Number(process.env.ROUND ?? 1);
const PREFIX = ROUND === 1 ? 'gen-' : `gen${ROUND}-`;

async function batch(n: number): Promise<void> {
  const file = `${dir}${PREFIX}${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const area = AREAS[n % AREAS.length];
  const style = STYLES[n % STYLES.length];
  const prompt =
    ROUND === 1 ? round1(area, style) : ROUND === 2 ? round2(area, style) : round3(area, style);
  const t0 = Date.now();
  const r = (await claude(prompt, RULES, SCHEMA)) as { items: unknown[] };
  writeFileSync(file, JSON.stringify({ n, round: ROUND, area, style, items: r.items }));
  console.log(
    `batch ${n} (${area.slice(0, 40)}): ${r.items.length} lines in ${((Date.now() - t0) / 1000).toFixed(0)} s`
  );
}

const round2 = (area: string, style: string) =>
  `Write 60 different SHORT lines (one to eight words each) a person types to their AI assistant while working with it. Work: ${area}.
Style of the person: ${style}.
For 30 of them, "before" is the last one to three sentences the AI wrote just before the line (a question, a proposal, options it offered, a finished step). For the other 30, "before" is empty: the line alone.
Cover every kind and none, about evenly: quick approvals in many wordings and with emoji, a pick among options by number, letter or a word from them, one-word or few-word format asks, quick corrections and undo asks, short questions asked to learn (some about everyday things, not only work), short rules, and short lines that are none (acknowledgements of a plan the person will act on themselves, waiting, small talk, facts). Vary the wording widely; avoid the plainest single words like "ok" on their own.
Every name, company, place and detail is invented. Then label each line by the rules.`;

const round3 = (area: string, style: string) =>
  `Write 60 different lines a person who works with an AI coding or writing agent all day types to it. Work: ${area}.
Style of the person: ${style}.
These are realistic working lines: often one to four sentences, sometimes several things at once or numbered answers to the AI's questions, sometimes pointing at a screenshot ("see [Image #1]") or a ticket or pull request number. For 30 of them, "before" is the end of the AI's last reply (a finished step, a question, options, a plan). For the other 30, "before" is empty.
About 30 of the 60 should rightly be none: plain requests and tasks ("can you fix the two failing tests and open a PR"), status checks ("did the deploy finish?"), housekeeping ("merge it, then start on the next ticket"), facts and context handed over, bug reports that do not say the AI got it wrong ("the export button does nothing on Safari" as a new issue), thanks, small talk. Polite words like "please", "can you", "make sure you" in a one-off request do not make a constraint. The other 30 spread across the kinds, often mixed into a longer line.
Every name, company, place and detail is invented. Then label each line by the rules.`;

const round1 = (area: string, style: string) =>
  `Write 60 different lines a person types to their AI assistant while working with it. Work: ${area}.
Style of the person: ${style}.
For 30 of them, "before" is the last one to four sentences the AI wrote just before the line (a question, a proposal, a finished step, options it offered). For the other 30, "before" is empty: the line alone, as a prompt history keeps it.
Make them varied and realistic: different people, jobs and projects; first asks and follow-ups. About 18 of the 60 should rightly be none. Spread the rest across the kinds, and give about 10 of them two or more kinds. Include tricky cases: "no" that is not a correction, "why" that complains, a rule said in passing, format feedback inside an approval, a choice made with a reason, sarcasm, a question asked to learn inside a request.
Every name, company, place and detail is invented. Then label each line by the rules.`;

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(dir, { recursive: true });
  const [from, to, par] = [
    Number(process.argv[2] ?? 0),
    Number(process.argv[3] ?? 1),
    Number(process.argv[4] ?? 1)
  ];
  const queue = Array.from({ length: to - from }, (_, i) => from + i);
  await Promise.all(
    Array.from({ length: par }, async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift())
        await batch(n).catch((e) => console.log(`batch ${n} failed: ${String(e).slice(0, 300)}`));
    })
  );
}
