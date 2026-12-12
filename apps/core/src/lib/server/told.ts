// What the user told Uuli, as the reveal, the Mirror and Get it ready send it: read from the truth
// layer when the prompt is built, never kept in the saved summary, so a line the user replaced or
// took back after a run is not sent again (docs/decisions/2026-12-07_one-truth-layer.md).
import { EXITS, type Gate } from './gate/index.ts';
import type { OutboundLine } from './gate/types.ts';
import { TOLD_HEADING } from './recall/prompt.ts';
import { toldLines } from './recall/truth-lines.ts';

/** The most told lines the section carries. */
export const OWN_TOLD_MAX = 150;

/**
 * The told section as one block of a prompt; `lines` is empty when there is nothing to send. A
 * line in the user's own words is `mine`, so the built-in categories never hold it on seal.
 */
export interface ToldSection {
  heading: string;
  lines: OutboundLine[];
  /** The claims its lines say, by id, so what was written from them knows when one is replaced. */
  claims: string[];
}

/**
 * The told lines the caller's exit hears, as they stand now (`toldLines`): what the user told Uuli
 * first, then what chats learned (guesses marked), at most `OWN_TOLD_MAX`. Each line passes the
 * caller's gate. An exit that hears no picture gets none.
 */
export async function toldSection(gate: Gate, now = new Date()): Promise<ToldSection> {
  const hears = EXITS[gate.exit].picture;
  if (!hears) return { heading: TOLD_HEADING, lines: [], claims: [] };
  const told = (await toldLines(null, now, hears, false)).slice(0, OWN_TOLD_MAX);
  const kept = await gate.keep(told);
  return {
    heading: TOLD_HEADING,
    lines: kept.map((l) => ({ text: `- ${l.text}`, ...(l.mine ? { mine: true as const } : {}) })),
    claims: kept.flatMap((l) => /^told:(c:.+)$/.exec(l.cite)?.[1] ?? [])
  };
}
