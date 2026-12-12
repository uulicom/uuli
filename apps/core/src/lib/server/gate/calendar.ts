// Which memory nodes may leave by an exit as plain lines. A calendar event's title is the one kind
// that may not always go.
import type { NodeRow } from '@uuli/memory';
import { EXITS, type Gate } from './index.ts';

/** The calendar items that carry an event's title: one per coming event, one per repeating one. */
const TITLED = new Set(['upcoming', 'recurring']);

/**
 * Whether a node may leave by `gate`'s exit as a plain line. A calendar title goes only on an exit
 * that fences others' words, or where the gate carries calendar and the user organised it (an
 * invite needs the fence, so who_am_i and my_day send it as an invite part).
 */
export function maySayNode(n: Pick<NodeRow, 'source' | 'kind' | 'facts'>, gate: Gate): boolean {
  if (n.source !== 'calendar' || !TITLED.has(n.kind ?? '')) return true;
  return EXITS[gate.exit].theirs === 'fence' || (gate.calendar && n.facts.invited === false);
}

/**
 * Whether a clash line may name the calendar event, or only its time: where the gate carries
 * calendar, and in the chat. Narrower than `maySayNode` by ruling: not the panel or Make.
 */
export function maySayClashTitle(gate: Gate): boolean {
  return gate.calendar || gate.exit === 'chat';
}
