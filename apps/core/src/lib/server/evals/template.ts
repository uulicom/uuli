// The facts-from-the-Mac test: what Uuli could answer about the list, what is coming up or app
// time with no AI, scored by the golden checks beside the AI's answer (scripts/facts-vs-words.ts).
// It reads memory, so import it only after UULI_HOME is set.
import { appTimeContext, appTimeLinesOf } from '../apptime/context.ts';
import { todayLine } from '../today.ts';
import { openGate, type Gate } from '../gate/index.ts';
import { calendarOf, calendarWhen } from '../person-model.ts';
import { DAY_MS } from '@uuli/contract';
import { AHEAD_DAYS } from '../processors/calendar-ahead.ts';
import { HEADINGS } from '../recall/prompt.ts';
import { maySayEvent } from '../recall/truth-lines.ts';
import { events } from '../truth/now.ts';
import { keepersContext, withTheirWords } from '../watch/context.ts';
import { appTimePeriod } from '../live/read-day-tool.ts';
import { isGoldenVia, type GoldenCase, type GoldenKind } from './golden.ts';

/** The golden kinds a template answers, each with the reads it says, in order. */
export const TEMPLATE_READS = {
  commitment: ['list'],
  coming: ['calendar', 'list'],
  apps: ['apps']
} as const satisfies Partial<Record<GoldenKind, readonly (keyof typeof HEADINGS)[]>>;

type TemplateKind = keyof typeof TEMPLATE_READS;
type Read = (typeof TEMPLATE_READS)[TemplateKind][number];

/** Whether a template answers cases of this kind. */
export function hasTemplate(kind: GoldenKind): kind is TemplateKind {
  return kind in TEMPLATE_READS;
}

/** Each read's lines for one case, through the gate of the exit the case is asked through. */
const READERS: {
  [R in Read]: (c: GoldenCase, gate: Gate, now: Date) => Promise<string[]>;
} = {
  // An MCP answer never carries others' words in a title; a chat's carries them fenced.
  list: async (c, gate, now) => (await keepersContext(gate, !c.via, now)).rows.map(withTheirWords),
  calendar: async (_c, gate, now) => {
    const ahead = (
      await events(now, new Date(now.getTime() + AHEAD_DAYS * DAY_MS), { now })
    ).filter((e) => maySayEvent(e, gate));
    const lines = (calendarOf(true, now, ahead) ?? []).map((e) => ({
      text: `${e.title}: ${calendarWhen(e, now)}`
    }));
    return (await gate.keep(lines)).map((l) => l.text);
  },
  // The days the case gives, by date, as the `app_time` tool takes them; else a typical day. A
  // period that does not read is a typical day too.
  apps: async (c, gate, now) => {
    const p = c.period ? appTimePeriod(c.period, now) : null;
    return appTimeLinesOf(await appTimeContext(gate, typeof p === 'string' ? null : p, now));
  }
};

/**
 * The answer Uuli writes for a case with no AI: the date, then each read's numbered lines under its
 * heading, gated as the case's exit. Null for a kind with no template or when every read is empty.
 */
export async function templateAnswer(c: GoldenCase, now: Date): Promise<string | null> {
  if (!hasTemplate(c.kind)) return null;
  const gate = await openGate(c.via && isGoldenVia(c.via) ? c.via : 'chat');
  const out = [todayLine(now)];
  let n = 0;
  for (const read of TEMPLATE_READS[c.kind]) {
    const lines = await READERS[read](c, gate, now);
    if (!lines.length) continue;
    out.push(`${HEADINGS[read]}:`, ...lines.map((l) => `[${++n}] ${l}`));
  }
  return n ? out.join('\n') : null;
}
