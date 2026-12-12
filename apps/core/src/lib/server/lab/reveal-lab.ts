// The reveal lab, development only: the reveal as `reveal/write.ts` writes it, from
// the packs, run on its own and timed step by step, beside the reveal Uuli made last. It keeps its
// result in the `reveal-lab` setting for /dev/reveal-lab to show and play, and never replaces the
// user's reveal.
import type { AccessChoice, Reveal } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { buildPacks } from '../reveal/packs.ts';
import { NARRATES, writeReveal, type WriteCall } from '../reveal/write.ts';

export type LabCall = WriteCall;

export interface LabState {
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  ms: { scan: number; build: number } | null;
  scanned: number;
  packChars: Record<string, number>;
  calls: LabCall[];
  /** When the opener was ready, when each chapter was whole in the stream, and the whole, in ms. */
  firstBeatAt: number | null;
  chapterTimes: number[];
  chaptersAt: number | null;
  /** Spoken lines that narrate the data (a banned word or a count), of all spoken lines. */
  narrating: { lines: number; of: number; examples: string[] } | null;
  reveal: Reveal | null;
  error?: string;
}

const g = globalThis as unknown as { uuliLab?: LabState };

export function labState(): LabState | null {
  return g.uuliLab ?? null;
}

/** Runs the lab once; a second call while one runs returns that one. */
export async function runRevealLab(): Promise<LabState> {
  if (g.uuliLab?.status === 'running') return g.uuliLab;
  const mem = await memory();
  const agent = (await mem.getSetting<AccessChoice>('access'))?.agent;
  const state: LabState = {
    status: 'running',
    startedAt: new Date().toISOString(),
    ms: null,
    scanned: 0,
    packChars: {},
    calls: [],
    firstBeatAt: null,
    chapterTimes: [],
    chaptersAt: null,
    narrating: null,
    reveal: null
  };
  g.uuliLab = state;
  if (!agent) {
    state.status = 'failed';
    state.error = 'The lab needs an AI chosen.';
    return state;
  }
  const t0 = performance.now();
  const since = () => Math.round(performance.now() - t0);
  void (async () => {
    try {
      const p = await buildPacks();
      state.ms = p.ms;
      state.scanned = p.scanned;
      state.packChars = Object.fromEntries(p.packs.map((x) => [x.id, x.chars]));
      state.packChars.profile = p.profile.join('\n').length;
      const offset = since();
      const w = await writeReveal(agent, p, {
        onCall: (c) => {
          if (!state.calls.includes(c)) state.calls.push(c);
        },
        onOpener: () => (state.firstBeatAt = since()),
        onChapter: () => state.chapterTimes.push(since())
      });
      // The calls' clocks start when writing does; the lab's start with the reads.
      for (const c of state.calls) {
        c.sentAt += offset;
        if (c.firstTextAt !== null) c.firstTextAt += offset;
        if (c.doneAt !== null) c.doneAt += offset;
      }
      state.chaptersAt = since();
      if (!w) throw new Error('The chapters could not be written.');
      state.reveal = w.reveal;
      const spoken = w.reveal.script.map((b) => b.text);
      const bad = spoken.filter((t) => NARRATES.test(t));
      state.narrating = { lines: bad.length, of: spoken.length, examples: bad.slice(0, 5) };
      state.status = 'done';
    } catch (e) {
      state.status = 'failed';
      state.error = e instanceof Error ? e.message : String(e);
    }
    await mem.setSetting('reveal-lab', state).catch(() => {});
  })();
  return state;
}
