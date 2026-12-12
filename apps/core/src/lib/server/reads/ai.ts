// The user's AI reads what each item is about, only with "Let my AI sort what Uuli flags" on
// (docs/decisions/2026-11-25_what-each-thing-is-about.md): background, no tools, on the
// model the user picked. Sealed by the read's gate: every line judged, others' words fenced with a fresh tag or
// held when aimed at an AI. Calendar events go as start times only, never titles.
import type { AgentChoice, Due } from '@uuli/contract';
import { startOfDay } from '@uuli/contract';
import { callAi } from '../ai/call.ts';
import { contactNames, withContactNames } from '../gate/names.ts';
import { todayLine } from '../today.ts';
import type { Gate } from '../gate/index.ts';
import type { OutboundLine, Part } from '../gate/types.ts';
import type { ItemRead } from './rules.ts';

export const readSystem = `You read items on the user's to-do list and say what each is really about, so their assistant can order them and get them ready. For each item give:
- job: the real task in at most 10 words, as a plain to-do in second person ("Add the new-tier pricing slide to the Halden deck").
- done_when: what done looks like in at most 12 words ("Marco has the updated deck before the 5 pm review"), or null if unclear.
- needs: up to 3 things it needs. For each, what (a few words) and file (the number of a listed file that is it, or null), and hint (where it might be, at most 10 words, or null) when no file is it.
- firm: true if the deadline is hard (someone is waiting at a set time, an event depends on it); why: at most 10 words.
- stakes: high, medium or low for the user, judged by what matters to them and who is waiting.
- minutes: about how long the work takes, a whole number.
- score: how sure you are of this read, 0 to 100.
Use only what is given. Never invent files, people or dates. No em-dashes.`;

const SCHEMA = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['n', 'job', 'done_when', 'needs', 'firm', 'why', 'stakes', 'minutes', 'score'],
        properties: {
          n: { type: 'integer' },
          job: { type: 'string' },
          done_when: { type: ['string', 'null'] },
          needs: {
            type: 'array',
            items: {
              type: 'object',
              required: ['what', 'file', 'hint'],
              properties: {
                what: { type: 'string' },
                file: { type: ['integer', 'null'] },
                hint: { type: ['string', 'null'] }
              }
            }
          },
          firm: { type: 'boolean' },
          why: { type: 'string' },
          stakes: { type: 'string', enum: ['high', 'medium', 'low'] },
          minutes: { type: 'integer' },
          score: { type: 'integer' }
        }
      }
    }
  }
};

/** One item as the AI sees it, before the gate seals it. */
export interface ReadInput {
  kind: string;
  /** Who it is from, as the gate names them (`Gate.name`). */
  who: string | null;
  due: Due | null;
  /** What the other person wrote: the title when it is theirs, and the message it came from. */
  words: string | null;
  /** The user's own title, when they wrote it. */
  own: string | null;
  /** The user's own line a promise was made in. */
  said?: string | null;
  /** The other person's line before that promise, which it may or may not answer. */
  before?: string | null;
  files: { name: string; at?: string }[];
  /** When calendar events near it start. */
  events: string[];
}

type Answer = {
  n: number;
  job: string;
  done_when: string | null;
  needs: { what: string; file: number | null; hint: string | null }[];
  firm: boolean;
  why: string;
  stakes: 'high' | 'medium' | 'low';
  minutes: number;
  score: number;
};

const clean = (s: string | null | undefined, max: number) =>
  s ? s.replace(/\s+/g, ' ').trim().slice(0, max) : undefined;

/** A due as the prompt says it: a time to the minute, or a day. */
const dueText = (due: Due | null): string =>
  due === null
    ? 'no date'
    : 'at' in due
      ? new Date(due.at).toString().slice(0, 21)
      : `${startOfDay(due.day).toDateString()}, all day`;

/** One item's parts: what Uuli says about it, its data lines, and their words, fenced. */
function itemParts(x: ReadInput, n: number): Part[] {
  const lines: (string | OutboundLine)[] = [
    `[${n}] ${x.kind}${x.who ? `, from ${x.who}` : ''}, due ${dueText(x.due)}`,
    ...(x.own ? [{ text: `  The user's own words: ${x.own}`, whole: x.own }] : []),
    x.files.length ? '  Files found by name:' : '  Files found by name: none',
    ...x.files.map((f, i) => ({
      text: `    (${i}) ${f.name}${f.at ? `, changed ${f.at.slice(0, 10)}` : ''}`,
      whole: f.name
    })),
    ...(x.events.length
      ? [
          `  Calendar events near it start at: ${x.events.map((at) => new Date(at).toString().slice(0, 21)).join('; ')}`
        ]
      : [])
  ];
  return [
    { lines },
    ...(x.words ? [`[${n}] What was asked:`, { theirs: x.words } as Part] : []),
    ...(x.said ? [`[${n}] What the user said they would do:`, { yours: x.said } as Part] : []),
    ...(x.before
      ? [`[${n}] The line before it, which it may not be about:`, { theirs: x.before } as Part]
      : [])
  ];
}

/**
 * Reads up to eight items in one call, sealed by the caller's `gate` (its count is the ledger
 * row). Returns each read by index, or null when the call failed (the rules' reads stand).
 */
export async function readWithAgent(
  agent: AgentChoice,
  gate: Gate<'read'>,
  inputs: ReadInput[],
  cares: string[],
  now = new Date()
): Promise<Map<number, Omit<ItemRead, 'by' | 'at'> & { fileIdx: (number | null)[] }> | null> {
  if (!inputs.length) return new Map();
  const sealed = await gate.seal({
    system: [readSystem],
    prompt: [
      todayLine(now),
      { heading: 'What matters to the user', lines: cares.map((c) => `- ${c}`) },
      ...inputs.flatMap(itemParts)
    ]
  });
  const r = await callAi<{ items: Answer[] }>({
    agent,
    system: sealed.system,
    prompt: sealed.prompt,
    schema: SCHEMA,
    ms: 120_000
  });
  if (!r.ok) return null;
  const out = new Map<number, Omit<ItemRead, 'by' | 'at'> & { fileIdx: (number | null)[] }>();
  // The call heard people by their labels; the read shows on the user's own screen with names.
  const labels = await contactNames();
  for (const raw of r.value.items ?? []) {
    const a = withContactNames(raw, labels);
    const x = inputs[a.n];
    if (!x || !a.job) continue;
    const needs = (a.needs ?? []).slice(0, 3);
    out.set(a.n, {
      job: clean(a.job, 120)!,
      ...(clean(a.done_when, 140) ? { done_when: clean(a.done_when, 140) } : {}),
      needs: needs.map((nd) => ({
        what: clean(nd.what, 80) ?? '',
        ...(nd.file === null && clean(nd.hint, 100) ? { hint: clean(nd.hint, 100) } : {})
      })),
      fileIdx: needs.map((nd) =>
        nd.file !== null && nd.file >= 0 && nd.file < x.files.length ? nd.file : null
      ),
      deadline: x.due ? { firm: !!a.firm, why: clean(a.why, 100) ?? '' } : null,
      stakes: a.stakes,
      minutes: Math.max(1, Math.min(600, Math.round(a.minutes || 0))) || undefined,
      score: Math.max(0, Math.min(100, Math.round(a.score || 0)))
    });
  }
  return out;
}
