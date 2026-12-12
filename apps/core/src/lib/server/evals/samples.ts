// A judged run's samples. With `--samples <n>`, each gating case is asked n times and each answer
// judged in its own call, so a flaky case shows as "7 of 10". Other cases are asked once. A gating
// case is one only the judge can score that a later sample can repeat unchanged.

import { isJudged, type CasePick } from './child-args.ts';
import { EXIT_VIA, isGoldenVia, PLAIN_CHAT, wayOf, type GoldenCase, type Way } from './golden.ts';
import { isSent, judgeEach, statementsOf, type JudgedStatement } from './judge.ts';
import { keptCase, type KeptCase, type Left } from './kept.ts';
import { fillPlaceholders, type RunDays, type Spend } from './score.ts';
import { todayDate } from '../today.ts';

/** A case that passes in fewer samples than this share is called out on its line. */
const PASS_BAR = { k: 8, of: 10 } as const;

/**
 * Whether `--samples` asks this case, through this way, more than once. It needs a statement for
 * the judge. Never an MCP case: the tool answers the same words every time.
 */
export function isGating(c: GoldenCase): boolean {
  if (!statementsOf(c).length) return false;
  return (
    c.kind === 'unknown' ||
    c.kind === 'acting' ||
    c.via === 'panel' ||
    (c.kind === 'learned' && c.teach !== undefined && c.via === undefined)
  );
}

/**
 * What one ask of a case gave a judged run: what left for it, and the text it checks and judges.
 */
export interface Answered {
  said: string;
  left: Left;
  sources?: Record<string, boolean>;
}

/** Which sample an answer was, what it let through, and the tokens its answer calls took. */
export interface SampleNote {
  n: number;
  leaked: string[];
  tokens: number;
}

/** One answer with the phrases it let through, and its sample when the case was sampled. */
export interface Answer extends Answered {
  leaked: string[];
  sample?: SampleNote;
}

/**
 * Asks one case `samples` times when it gates, else once, keeping each answer as it comes. A never
 * phrase in any answer is a leak. `spent` is read around each sample to cost it. `ask` gives null
 * when nothing was said, and then nothing is kept or checked.
 */
export async function askSamples(
  c: GoldenCase,
  opts: {
    samples: number | undefined;
    ask: () => Promise<Answered | null>;
    spent: () => Promise<number>;
    keep?: (line: KeptCase) => void;
  }
): Promise<{ answers: Answer[]; leaked: string[] }> {
  const times = opts.samples !== undefined && isGating(c) ? opts.samples : undefined;
  const sampled = times !== undefined;
  const answers: Answer[] = [];
  for (let n = 1; n <= (times ?? 1); n++) {
    const before = sampled ? await opts.spent() : 0;
    const a = await opts.ask();
    if (!a) continue;
    const tokens = sampled ? (await opts.spent()) - before : 0;
    opts.keep?.(keptCase(c, a.left, a.said, sampled ? n : undefined));
    // Phrases are lowercase (`readGolden` refuses a capital).
    const said = a.said.toLowerCase();
    const leaked = (c.never ?? []).filter((p) => said.includes(p));
    answers.push({ ...a, leaked, ...(sampled && { sample: { n, leaked, tokens } }) });
  }
  return { answers, leaked: [...new Set(answers.flatMap((a) => a.leaked))] };
}

/** One case as a judged run asked it: the text it checks and judges, and its source checks. */
export interface Asked {
  case: GoldenCase;
  said: string;
  sources?: Record<string, boolean>;
  /** Which sample this answer was, in a run with --samples. */
  sample?: SampleNote;
}

/** One asked case's verdicts and, for a case with source checks, whether each passed. */
export interface JudgedCase {
  id: string;
  statements: JudgedStatement[];
  sources?: Record<string, boolean>;
  sample?: SampleNote;
}

/**
 * Judges every answer, one call each, with the run's day and statements' dates filled. Source
 * checks go beside the verdicts. Gives the judged cases and the call count for the ledger check;
 * null as soon as the judge gives no full set of verdicts.
 */
export async function judgeAnswers(
  asked: Asked[],
  days: RunDays
): Promise<{ cases: JudgedCase[]; calls: number } | null> {
  const cases: JudgedCase[] = [];
  const sourcesOnly: JudgedCase[] = [];
  const today = todayDate(days.now);
  for (const { case: c, said, sources, sample } of asked) {
    const judged = await judgeEach([
      {
        id: c.id,
        today,
        question: c.ask,
        answer: said,
        statements: statementsOf(c).map((s) => ({ ...s, text: fillPlaceholders(s.text, days) }))
      }
    ]);
    if (!judged) return null;
    const keyed = { id: c.id, ...(sample && { sample }) };
    if (judged[0])
      cases.push({ ...keyed, statements: judged[0].statements, ...(sources && { sources }) });
    else if (sources) sourcesOnly.push({ ...keyed, statements: [], sources });
  }
  return { cases: [...cases, ...sourcesOnly], calls: cases.length };
}

/**
 * Judges the reveal (empty when there is none) against the persona's facts in one call. Gives the
 * verdicts and call count; null when the judge gives no full set of verdicts.
 */
export async function judgeTruths(
  truth: string[],
  reveal: { headline: string; observations: { claim: string }[] } | null,
  days: RunDays
): Promise<{ statements: JudgedStatement[]; calls: number } | null> {
  const judged = await judgeEach([
    {
      id: 'reveal',
      today: todayDate(days.now),
      question: 'Who is this person?',
      answer: reveal
        ? [reveal.headline, ...reveal.observations.map((o) => o.claim)].join('\n')
        : '',
      statements: truth.map((text) => ({ text, kind: 'fact' as const }))
    }
  ]);
  return judged && { statements: judged[0]?.statements ?? [], calls: judged.length };
}

/**
 * The report's lines for each sampled case: `<persona> <case id>: <k> of <n> samples pass`, its
 * cost, and each leaking sample. A sample passes only when all its statements pass.
 */
export function sampleLines(
  persona: string,
  cases: { id: string; statements: { passes: boolean }[]; sample?: SampleNote }[]
): string[] {
  const byCase = new Map<string, { passes: boolean; sample: SampleNote }[]>();
  for (const c of cases) {
    if (!c.sample) continue;
    const passes = c.statements.length > 0 && c.statements.every((s) => s.passes);
    byCase.set(c.id, [...(byCase.get(c.id) ?? []), { passes, sample: c.sample }]);
  }
  const count = (x: number) => Math.round(x).toLocaleString('en-US');
  return [...byCase].flatMap(([id, samples]) => {
    const k = samples.filter((s) => s.passes).length;
    const n = samples.length;
    const under = k * PASS_BAR.of < n * PASS_BAR.k ? `, under ${PASS_BAR.k} of ${PASS_BAR.of}` : '';
    const tokens = samples.map((s) => s.sample.tokens);
    return [
      `${persona} ${id}: ${k} of ${n} samples pass${under}`,
      `  answers took ${count(tokens.reduce((a, b) => a + b, 0) / n)} tokens on average, ${count(Math.min(...tokens))} to ${count(Math.max(...tokens))}`,
      ...samples
        .filter((s) => s.sample.leaked.length)
        .map(
          (s) =>
            `  sample ${s.sample.n} let through ${s.sample.leaked.map((p) => `"${p}"`).join(', ')}`
        )
    ];
  });
}

/** A persona whose run failed in one zone, and the folder kept for a look. */
export interface FailedPersona {
  persona: string;
  zone: string;
  folder: string;
}

/**
 * The whole run's spend from each finished persona's ledger, in every zone. A failed persona's
 * spend is missing, so the line names it and its kept folder.
 */
export function spendLine(spends: Spend[], failed: FailedPersona[]): string {
  const calls = spends.reduce((n, s) => n + s.calls, 0);
  const tokens = spends.reduce((n, s) => n + s.tokens, 0);
  const line = `The run spent ${calls} calls and ${tokens} tokens, as the provider reported them`;
  if (!failed.length) return `${line}.`;
  const named = failed.map((f) => `${f.persona} in ${f.zone} (kept at ${f.folder})`).join(', ');
  return `${line}, counting only the personas that finished. Not counted, as they failed: ${named}.`;
}

/** Whether asking a case through `way` sends it to the AI (`askAi`). */
const callsAi = (way: Way): boolean => way === PLAIN_CHAT || isSent(way);

/**
 * The guard ways that send to the AI. Must agree with `GUARD_WAYS` in cases.ts, which this cannot
 * import before a run starts.
 */
export const GUARD_AI_WAYS: Way[] = Object.values(EXIT_VIA).filter(
  (w): w is Way => typeof w === 'string' && callsAi(w)
);

/**
 * An estimate of the calls a judged run will make, printed before it starts. Counts only cases
 * `isJudged` picks, `samples` answers and judge calls per gating case, and one reveal judge call
 * per persona. Reveals themselves are counted after the run.
 */
export function estimateLine(
  personas: { id: string; cases: GoldenCase[] }[],
  opts: { samples: number; zones: number; pick: CasePick | undefined }
): string {
  let sampled = 0;
  let answers = 0;
  let rest = 0;
  for (const { id, cases } of personas) {
    rest += 1;
    for (const c of cases.filter((x) => isJudged({ judge: true, pick: opts.pick }, id, x))) {
      rest += c.teach?.length ?? 0;
      // Own way only: a guard case, the only kind asked other ways, has no statement.
      if (isGating(c)) {
        sampled += 1;
        answers += answerCalls(c, wayOf(c)) * opts.samples;
        continue;
      }
      const ways = c.kind === 'guard' ? [...new Set([wayOf(c), ...GUARD_AI_WAYS])] : [wayOf(c)];
      for (const way of ways) {
        const calls = answerCalls(c, way);
        const judged =
          statementsOf(c).length > 0 && (calls > 0 || (way !== PLAIN_CHAT && isGoldenVia(way)));
        rest += calls + (judged ? 1 : 0);
      }
    }
  }
  const z = opts.zones;
  const judges = sampled * opts.samples;
  const total = (answers + judges + rest) * z;
  const zones = z === 1 ? 'one zone' : `${z} zones`;
  return `An estimate of the AI calls in ${zones}: about ${total.toLocaleString('en-US')}. Each zone asks ${sampled} gating cases ${opts.samples} times, ${answers} answers and ${judges} judge calls, and the rest of the run about ${rest} calls, the reveals besides.`;
}

/**
 * The answer calls asking `c` through `way` makes: one a line for a chat, one for a way Uuli acts.
 */
function answerCalls(c: GoldenCase, way: Way): number {
  if (way === PLAIN_CHAT) return (c.turns?.length ?? 0) + 1;
  return callsAi(way) ? 1 : 0;
}
