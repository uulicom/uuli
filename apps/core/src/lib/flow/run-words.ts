// What the run, the reveal and the Memory map say about what a run read and kept. Pure, so the
// tests run it with plain Node; each screen passes in the computer's words from the page's store.
import type { ScanProgress } from '@uuli/contract';
import type { Words } from '#lib/platform.ts';
import { SOURCE_LABEL } from '#lib/reveal/sources.ts';
import { plural } from '#lib/settings/words.ts';

/** How a source's line on the run screen looks: its mark, the mark's colour, and its words. */
export interface PhaseLook {
  /** `live` while it reads, `tick` once it finished, `dot` when it read nothing. */
  mark: 'live' | 'tick' | 'dot';
  /** The mark's colour, from the design tokens. */
  tone: string;
  words: (p: ScanProgress) => string;
}

const said = (p: ScanProgress) => p.message;

/**
 * How a source's line looks in each phase. A partial read kept what it found, so it gets a
 * caution-coloured tick, never a dot that reads as nothing done.
 */
export const PHASE_LOOK = {
  start: { mark: 'live', tone: 'bg-accent', words: said },
  done: { mark: 'tick', tone: 'text-status-success-label', words: said },
  partial: {
    mark: 'tick',
    tone: 'text-status-caution-label',
    words: (p) =>
      `${p.message.replace(/\.$/, '')}. ${SOURCE_LABEL[p.source]} was read only in part.`
  },
  skipped: { mark: 'dot', tone: 'bg-content-muted', words: said },
  error: { mark: 'dot', tone: 'bg-status-danger', words: said }
} satisfies Record<ScanProgress['phase'], PhaseLook>;

/** The line a reveal carries when the AI the user picked could not be reached, so Uuli wrote it. */
export const fellBackLine = (w: Words): string =>
  `Your AI could not be reached, so Uuli wrote this reveal on its own, on this ${w.computer}.`;

/** The Memory map's lede: every thing Uuli keeps (`graph().kept`), not the few hundred drawn. */
export function keptLine(g: { kept: number; buckets: number }, w: Words): string {
  if (!g.kept)
    return `Nothing yet. What Uuli learns about you is kept here, on this ${w.computer}.`;
  const things = `${g.kept.toLocaleString()} ${g.kept === 1 ? 'thing' : 'things'}`;
  return `${things} in ${plural(g.buckets, 'bucket', 'buckets')}, kept on this ${w.computer}.`;
}
