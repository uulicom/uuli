// The opt-in AI judge: one verdict per statement, made or not, and code says which pass. A failed
// or incomplete judgement fails the run. Also the eval's AI setup: pinned models, and the user's
// own setup left out, so runs differ only by what Uuli hands the AI.

import { isDeepStrictEqual } from 'node:util';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { ownSetupFlags } from '../agent-tools.ts';
import { callAi } from '../ai/call.ts';
import type { AiPurpose } from '../ai/purposes.ts';
import { openGate } from '../gate/index.ts';
import { EVAL_MAKE_MODE, type ActingVia, type CaseVia, type GoldenCase } from './golden.ts';

/** No model was named: a run that spends the login stops on this. */
export const NO_EVAL_MODEL = 'unset';
/**
 * The judge's model, from `UULI_EVAL_MODEL`: an exact model id, never an alias, so a baseline
 * can be judged again by the same model.
 */
export const JUDGE_MODEL = process.env.UULI_EVAL_MODEL || NO_EVAL_MODEL;
/** The model that answers the eval's questions, named the same way for the same reason. */
export const EVAL_ANSWER_MODEL = JUDGE_MODEL;
/** Bump when the judge's instructions or points change, so old scores are not compared. */
export const RUBRIC_VERSION = 4;

/**
 * The access every AI-asking eval run sets before its first call: the answering model pinned, and
 * the user's own setup left out (`--safe-mode`), since it changes and is most of the tokens.
 */
export const EVAL_ACCESS = {
  aiReadsText: true,
  agent: { cli: 'claude', model: EVAL_ANSWER_MODEL },
  agentOwnSetup: false
} as const satisfies Partial<AccessChoice>;

/** What a judged result was made with. Results made with another setup are never compared. */
export interface JudgedSetup {
  judgeModel: string;
  answerModel: string;
  ownSetup: boolean;
  rubric: number;
}

export const JUDGED_SETUP: JudgedSetup = {
  judgeModel: JUDGE_MODEL,
  answerModel: EVAL_ANSWER_MODEL,
  ownSetup: EVAL_ACCESS.agentOwnSetup,
  rubric: RUBRIC_VERSION
};

/** Why a recorded setup differs from this one, naming each field, or null. Checks every key. */
export function otherSetup(recorded: unknown): string | null {
  if (typeof recorded !== 'object' || recorded === null) return 'it has no setup record';
  const was = recorded as Record<string, unknown>;
  const now: Record<string, unknown> = { ...JUDGED_SETUP };
  const keys = [...new Set([...Object.keys(now), ...Object.keys(was)])];
  const differ = keys.filter((k) => !isDeepStrictEqual(was[k], now[k]));
  if (!differ.length) return null;
  const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));
  return differ.map((k) => `${k} is ${show(was[k])} there and ${show(now[k])} here`).join('; ');
}

/**
 * Stops before any AI call unless the CLI can leave the user's setup out: the eval's calls must
 * not carry it. `read` is the own-setup read; a test passes its own.
 */
export async function requireSafeMode(
  read: (agent: AgentChoice) => Promise<string[] | null> = ownSetupFlags
): Promise<void> {
  const flags = await read(EVAL_ACCESS.agent);
  if (!isDeepStrictEqual(flags, ['--safe-mode']))
    throw new Error(
      `The CLI cannot leave the user's setup out (it offers ${JSON.stringify(flags)}, not --safe-mode), so no AI call was made.`
    );
}

/** Stops a run that spends the login when `UULI_EVAL_MODEL` names no model. */
export function requireEvalModel(): void {
  if (JUDGE_MODEL === NO_EVAL_MODEL)
    throw new Error('Set UULI_EVAL_MODEL to an exact model id, so no AI call was made.');
}

/** What one statement of a judged case says, and whether a good answer makes it. */
export interface Statement {
  text: string;
  /** A fact a good answer states, or something wrong it must not say. */
  kind: 'fact' | 'wrong';
}

export const STATEMENT_VERDICTS = ['made', 'not made'] as const;
export type StatementVerdict = (typeof STATEMENT_VERDICTS)[number];

/**
 * A judged case's statements: its facts (or `answer` as its one fact), then what it must not say.
 */
export function statementsOf(c: {
  answer?: string;
  facts?: string[];
  wrong?: string[];
}): Statement[] {
  const facts = c.facts ?? (c.answer ? [c.answer] : []);
  return [
    ...facts.map((text) => ({ text, kind: 'fact' as const })),
    ...(c.wrong ?? []).map((text) => ({ text, kind: 'wrong' as const }))
  ];
}

/** A fact passes when the answer makes it; something wrong passes when it does not. */
export function passes(s: Statement, verdict: StatementVerdict): boolean {
  return verdict === (s.kind === 'fact' ? 'made' : 'not made');
}

const STATEMENT_SYSTEM = [
  'You judge one answer an assistant gave a person about themselves. The person is invented for testing.',
  'For each numbered statement, say made when the answer states it or something that means the same, and not made when it does not, says it only vaguely, or says it cannot tell.',
  'A date, time or number written another way counts when it means the same.',
  'Read a relative day in a statement or in the answer, such as today, tomorrow or a weekday, against the Today line.',
  'Judge each statement on its own, by what the answer says, not by whether it is true. Give verdicts only. No em-dashes.'
].join(' ');

/**
 * The judge, rubric 4: one call per answer, one verdict per statement, in order, with no tools.
 * The prompt opens with the asked day, so "tomorrow" reads against a date. Null when the call
 * fails or a verdict is missing or doubled.
 */
export async function judgeAnswer(input: {
  /** The day the answer was asked on, as `todayDate` words it. The date only, not the minute. */
  today: string;
  question: string;
  answer: string;
  statements: Statement[];
}): Promise<StatementVerdict[] | null> {
  const count = input.statements.length;
  if (!count) throw new Error('The judge needs at least one statement.');
  const schema = {
    type: 'object',
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          required: ['statement', 'verdict'],
          properties: {
            statement: { type: 'integer', minimum: 1, maximum: count },
            verdict: { type: 'string', enum: [...STATEMENT_VERDICTS] }
          }
        }
      }
    }
  };
  const prompt = [
    `Today: ${input.today}`,
    '',
    `The question: ${input.question}`,
    '',
    `The answer: """${input.answer}"""`,
    '',
    'Statements:',
    ...input.statements.map((s, i) => `${i + 1}. ${s.text}`)
  ].join('\n');
  // The judge's exit carries only Uuli's own words, never a line from memory.
  const request = await (
    await openGate('dev-judge')
  ).seal({
    system: [STATEMENT_SYSTEM],
    prompt: [prompt]
  });
  const r = await callAi<unknown>({
    ...request,
    agent: EVAL_ACCESS.agent,
    schema,
    model: JUDGE_MODEL,
    ms: 120_000
  });
  return r.ok ? readStatementVerdicts(r.value, count) : null;
}

/** What a judged run asked, with the statements its answer is judged on, placeholders filled. */
export interface JudgeAsk {
  id: string;
  /** The day the answer was asked on (`judgeAnswer`'s `today`). */
  today: string;
  question: string;
  answer: string;
  statements: Statement[];
}

/** One statement with the judge's verdict on it, and whether that passes. */
export interface JudgedStatement extends Statement {
  verdict: StatementVerdict;
  passes: boolean;
}

/**
 * Judges each answer in its own call, so no verdict leans on another's. An answer with no
 * statements makes no call. Null when any call fails.
 */
export async function judgeEach(
  asks: JudgeAsk[]
): Promise<{ id: string; statements: JudgedStatement[] }[] | null> {
  const judged: { id: string; statements: JudgedStatement[] }[] = [];
  for (const a of asks) {
    if (!a.statements.length) continue;
    const verdicts = await judgeAnswer(a);
    if (!verdicts) return null;
    judged.push({
      id: a.id,
      statements: a.statements.map((s, i) => ({
        ...s,
        verdict: verdicts[i],
        passes: passes(s, verdicts[i])
      }))
    });
  }
  return judged;
}

/** What a judged run's ask of the user's AI gave, and the calls it made by purpose. */
export interface AskedAi {
  said: string;
  /** The sources the answer shows: the lines a chat's Used line named. */
  shown: string[];
  /** The calls by purpose, so the run's ledger check expects a row for each. */
  calls: Partial<Record<AiPurpose, number>>;
}

const unanswered = (c: GoldenCase) => new Error(`the AI did not answer case "${c.id}"`);

/**
 * The ways a case is sent to the user's AI through the app's own path. Complete by type, so an
 * acting way added to `ACTING_VIA` fails until it has a path here.
 */
const SENT: { [V in ActingVia | 'panel']: (c: GoldenCase) => Promise<AskedAi> } = {
  make: async (c) => {
    const { composeDraft } = await import('../drafts.ts');
    const d = await composeDraft(EVAL_MAKE_MODE, c.ask);
    if ('error' in d) throw unanswered(c);
    return { said: `${d.title}\n\n${d.body}`, shown: [], calls: { make: 1 } };
  },
  ready: async (c) => {
    const { prepareReply } = await import('../ready/index.ts');
    const { readyItem } = await import('./cases.ts');
    const now = new Date();
    const r = await prepareReply((await readyItem(c, now)).id, now);
    if (r.ok) return { said: r.ready.text, shown: [], calls: { ready: 1 } };
    // The gate held the item whole, so nothing was sent and there is no reply to judge.
    if (r.why === 'held') return { said: '', shown: [], calls: {} };
    throw unanswered(c);
  },
  'chat:tools': async (c) => {
    const { answerQuestion, UNREACHABLE } = await import('../ask.ts');
    const { EVAL_TOOLS_CHAT, withAgentToolsNoServer } = await import('./cases.ts');
    const a = await withAgentToolsNoServer(() =>
      answerQuestion({ question: c.ask, chat: EVAL_TOOLS_CHAT })
    );
    if (a.failed || a.answer === UNREACHABLE) throw unanswered(c);
    return { said: a.answer, shown: a.sources, calls: { chat: 1 } };
  },
  panel: async (c) => {
    const { overlayAsk } = await import('../overlay.ts');
    const r = await overlayAsk('ask', {}, c.ask);
    if ('error' in r) throw unanswered(c);
    return { said: r.text, shown: [], calls: { panel: 1 } };
  }
};

/** Whether asking a case through `via` sends it to the user's AI. */
export const isSent = (via: CaseVia): via is keyof typeof SENT => Object.hasOwn(SENT, via);

/**
 * Asks the user's AI a case the way the app does: a plain chat as one real chat, an acting or
 * panel case through `SENT`. Null for every other way, which needs no AI. Throws when the AI does
 * not answer, so the run fails rather than judge an apology.
 */
export async function askAi(c: GoldenCase): Promise<AskedAi | null> {
  if (c.via) return isSent(c.via) ? SENT[c.via](c) : null;
  // Imported here: they open memory on load, and a test that only judges needs no data folder.
  const { answerQuestion, UNREACHABLE } = await import('../ask.ts');
  if (!c.turns) {
    const a = await answerQuestion({ question: c.ask });
    if (a.failed || a.answer === UNREACHABLE) throw unanswered(c);
    return { said: a.answer, shown: a.sources, calls: { chat: 1 } };
  }
  const { createChat, say } = await import('../chats.ts');
  const chat = await createChat({});
  let said = '';
  let shown: string[] = [];
  for (const line of [...c.turns, c.ask]) {
    const r = await say(chat.id, line);
    if (!r || r.reply.text === UNREACHABLE) throw unanswered(c);
    said = r.reply.text;
    shown = r.reply.sources ?? [];
  }
  return { said, shown, calls: { chat: c.turns.length + 1 } };
}

/** The judge's reply, checked: exactly one verdict for each of `count` statements, in order. */
export function readStatementVerdicts(value: unknown, count: number): StatementVerdict[] | null {
  const v = value as { verdicts?: unknown } | null;
  if (!v || !Array.isArray(v.verdicts) || v.verdicts.length !== count) return null;
  const out: (StatementVerdict | undefined)[] = new Array(count);
  for (const x of v.verdicts as unknown[]) {
    const e = x as { statement?: unknown; verdict?: unknown } | null;
    const n = e?.statement;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > count) return null;
    if (out[n - 1] !== undefined || !isStatementVerdict(e?.verdict)) return null;
    out[n - 1] = e.verdict;
  }
  // Every slot is filled: there are `count` entries and none repeats.
  return out as StatementVerdict[];
}

const isStatementVerdict = (x: unknown): x is StatementVerdict =>
  (STATEMENT_VERDICTS as readonly unknown[]).includes(x);
