// The sources Uuli reads, one per scan kind: what Settings lists under "What Uuli has read" and
// what Forget takes. A live reader belongs to the scan kind its id starts with (`browser.visits`
// is `browser`'s), so it needs no row of its own.
import type { DeepChoice, Source, SourceKind } from '@uuli/contract';
import { describeSources } from '@uuli/funnel';
import { SWITCHES } from '../../switches.ts';

export type SourceInfo = Pick<Source, 'id' | 'reads' | 'gatedBy' | 'runs'> & { label: string };

/**
 * The deep switch that gates a scan kind's text for topics. With it off the scan still finishes on
 * names and counts, so a text topic was not looked for.
 */
export const TOPIC_TEXT_SWITCH: Partial<Record<SourceKind, keyof DeepChoice>> = {
  files: 'documents',
  browser: 'searches',
  agents: 'aiPrompts'
};

/** The deep switch that gates part of each scan kind's read, where one does. */
const GATED_BY: Partial<Record<SourceKind, keyof DeepChoice>> = {
  ...TOPIC_TEXT_SWITCH,
  messages: 'messages',
  calendar: 'calendar',
  mail: 'mail',
  apps: 'fullDisk'
};

/** One row per scan kind, in the funnel's order, with its label and words from the scanner. */
export const SOURCES: SourceInfo[] = describeSources().map((s) => {
  const gate = GATED_BY[s.kind];
  return {
    id: s.kind,
    label: s.label,
    reads: s.reads,
    runs: 'scan',
    ...(gate ? { gatedBy: SWITCHES[gate] } : {})
  };
});
