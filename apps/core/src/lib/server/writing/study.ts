// "Let my AI study how I write", off by default. On: read the user's words into the corpus,
// measure them, have their AI write the guide. Off: forget all that, keep what the user said.
import { memory } from '@uuli/memory';
import { refreshCorpus, refreshing } from './corpus.ts';
import { guideView, writeGuide } from './guide.ts';
import { forgetState, saveChoice, writingChoice, writingState } from './state.ts';

/** Reads, measures and writes the guide, in that order. Awaitable, for scripts and tests. */
export async function studyNow(): Promise<{ kept: number; guide: boolean }> {
  const last = await refreshCorpus();
  const guide = await writeGuide();
  return { kept: last?.kept ?? 0, guide: !!guide };
}

export async function setStudy(on: boolean): Promise<void> {
  await saveChoice({ study: on });
  if (!on) {
    await forgetState();
    return;
  }
  void studyNow().catch((e) => console.error('uuli: studying your writing failed', e));
}

/** What the screens show: the switch, counts by register and source, the guide. Never text. */
export async function writingStatus() {
  const choice = await writingChoice();
  const state = await writingState();
  const counts = choice.study ? await (await memory()).writingCounts() : [];
  const byRegister: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  for (const c of counts) {
    byRegister[c.register] = (byRegister[c.register] ?? 0) + c.n;
    bySource[c.source] = (bySource[c.source] ?? 0) + c.n;
  }
  return {
    study: choice.study,
    working: refreshing() ? 'reading' : (state.working ?? null),
    refreshedAt: state.refreshedAt ?? null,
    pieces: { byRegister, bySource },
    last: state.last ?? null,
    guide: await guideView()
  };
}
