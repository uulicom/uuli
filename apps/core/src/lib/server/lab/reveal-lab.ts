// The reveal lab, development only: the reveal as `reveal/write.ts` writes it, from
// the packs, run on its own and timed step by step, beside the reveal Uuli made last. It keeps its
// result in the `reveal-lab` setting for /dev/reveal-lab to show and play, and never replaces the
// user's reveal.
import type { AccessChoice, AgentCli, Reveal } from '@uuli/contract';
import { defaultProfileDir, detectAgents } from '@uuli/funnel';
import { ownProfileDir } from '../agent-env.ts';
import { readHome } from '../homes.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { fullTextAllowed, profileId, profilesForSettings } from '../mcp-grants.ts';
import type { Discovery } from '../reveal/discovery.ts';
import { investigate } from '../reveal/study.ts';
import { memory } from '@uuli/memory';
import { buildPacks } from '../reveal/packs.ts';
import { NARRATES, writeReveal, type WriteCall, type WriterFailure } from '../reveal/write.ts';

export type LabCall = WriteCall;

export function writerError(ai: string, reason: WriterFailure) {
  const messages: Record<WriterFailure, string> = {
    'sign-in': `Uuli couldn’t use your ${ai} sign-in for this run. Check the selected profile in Settings or choose another AI.`,
    limit: `${ai} reported a usage limit. Try again when the limit resets.`,
    timeout: `${ai} took too long to write the reveal. Try again.`,
    'no-ledger': 'Uuli couldn’t record the request. No examples were sent.',
    failed: `${ai} didn’t return a story. Check the connection and sign-in in Settings.`,
    unreadable: `Uuli couldn’t read the format of ${ai}’s reply. Try writing again.`,
    empty: `${ai} returned no chapters for the selected examples.`,
    rejected:
      'None of the proposed observations passed Uuli’s evidence checks. Review the selected examples below.'
  };
  return messages[reason];
}

// The user may pick a different writer for a single study. Never change Settings
// or accept a profile path from the browser. Both profiles must allow full text.
async function alternateWriter(access: AccessChoice) {
  if (!access.agent || !(await fullTextAllowed(access))) return null;
  const home = readHome();
  if (!home) return null;
  const cli = access.agent.cli === 'codex' ? 'claude' : 'codex';
  const profileDir = defaultProfileDir(home, cli);
  if (!ownProfileDir(profileDir, home)) return null;
  const agent = { cli, profileDir } as const;
  if (!(await fullTextAllowed(access, agent))) return null;
  const found = await detectAgents({ home, foldersOnly: true });
  return found.some((a) => a.cli === cli && a.path && a.profiles.some((p) => p.dir === profileDir))
    ? agent
    : null;
}

// Display only. A write checks the actual permission before and after the read.
export async function labAccess() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (access?.privateMode) return { state: 'private' } as const;
  if (!access?.agent) return { state: 'disconnected' } as const;
  const profile = (await profilesForSettings()).find((p) => p.primary);
  if (!profile) throw new Error('The selected AI changed. Check again.');
  return {
    state: 'connected',
    cli: access.agent.cli,
    alternate: (await alternateWriter(access).catch(() => null))?.cli,
    fullText: access.aiReadsText === true,
    profile: { id: profile.id, fullText: profile.fullText }
  } as const;
}

export type LabAccess = Awaited<ReturnType<typeof labAccess>>;

export interface LabState {
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  writer?: AgentCli;
  mode?: 'classic' | 'study' | 'preview';
  discovery?: Discovery;
  proposed?: number;
  preview?: boolean;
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
export async function runRevealLab(
  mode: 'classic' | 'preview' | 'study' = 'classic',
  once?: 'codex' | 'claude',
  expectedProfile?: string
): Promise<LabState> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  let agent = access?.agent;
  const state: LabState = {
    status: 'running',
    mode,
    startedAt: new Date().toISOString(),
    preview: mode === 'preview',
    discovery:
      mode === 'classic'
        ? undefined
        : { stage: 'Reading enabled sources', coverage: [], trails: [] },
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
  if (!access || (!state.preview && (!agent || !(await fullTextAllowed(access, agent))))) {
    state.status = 'failed';
    state.error = access?.privateMode
      ? 'Private mode is on. Only the local preview is available.'
      : !agent
        ? 'Choose an AI in Uuli Dev to write a reveal.'
        : access?.aiReadsText !== true
          ? 'To write a reveal, turn on “Let my AI read the full text” above.'
          : 'Full text is off for the selected AI profile.';
    return state;
  }
  // A stale tab must never send a study to a different selected profile.
  if (!state.preview && expectedProfile !== undefined) {
    const home = readHome();
    if (
      !agent ||
      !home ||
      profileId({
        cli: agent.cli,
        profileDir: agent.profileDir || defaultProfileDir(home, agent.cli)
      }) !== expectedProfile
    ) {
      state.status = 'failed';
      state.error = 'Your selected AI changed. Check the writer and try again.';
      return state;
    }
  }
  if (once) {
    const alternate = mode === 'study' ? await alternateWriter(access) : null;
    if (!alternate || alternate.cli !== once) {
      state.status = 'failed';
      state.error = 'This profile is unavailable or full text is off. Check access and try again.';
      return state;
    }
    agent = alternate;
  }
  if (!state.preview) state.writer = agent?.cli;
  if (g.uuliLab?.status === 'running') return g.uuliLab;
  g.uuliLab = state;
  const t0 = performance.now();
  const since = () => Math.round(performance.now() - t0);
  void (async () => {
    try {
      const now = new Date();
      const study = state.discovery ? await investigate(access, state.discovery, now) : undefined;
      const p = study?.evidence.portrait ?? (await buildPacks());
      const current = await mem.getSetting<AccessChoice>('access');
      if (
        JSON.stringify(current) !== JSON.stringify(access) ||
        (!state.preview &&
          (!(await fullTextAllowed(current)) || !(await fullTextAllowed(current, agent))))
      ) {
        state.discovery = undefined;
        throw new Error('Access changed during the read. Run again with the new settings.');
      }
      state.ms = p.ms;
      state.scanned = p.scanned;
      state.packChars = Object.fromEntries(p.packs.map((x) => [x.id, x.chars]));
      state.packChars.profile = p.profile.join('\n').length;
      if (state.discovery) {
        if (!p.packs.length)
          throw new Error(
            'No independent examples cleared the repeat threshold. Check the sources below.'
          );
        if (state.preview) {
          state.discovery.stage = 'Local preview complete';
          state.status = 'done';
          return;
        }
        state.discovery.stage = 'Writing from the selected examples';
      }
      if (state.preview || !agent) throw new Error('Choose an AI before writing.');
      const offset = since();
      let failure: WriterFailure = 'failed';
      const w = await writeReveal(agent, p, {
        onDraft: (count) => {
          state.proposed = count;
        },
        onFailure: (reason) => {
          failure = reason;
        },
        study,
        now,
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
      if (!w) throw new Error(writerError(AI_NAME[agent.cli], failure));
      state.reveal = w.reveal;
      const spoken = w.reveal.script.map((b) => b.text);
      const bad = spoken.filter((t) => NARRATES.test(t));
      state.narrating = { lines: bad.length, of: spoken.length, examples: bad.slice(0, 5) };
      if (state.discovery) state.discovery.stage = 'Story ready';
      state.status = 'done';
    } catch (e) {
      state.status = 'failed';
      state.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (state.discovery)
        setTimeout(() => {
          state.discovery = undefined;
        }, 30 * 60_000).unref();
    }
    // The drill-down includes private snippets. Keep it out of settings.
    if (!state.preview)
      await mem.setSetting('reveal-lab', { ...state, discovery: undefined }).catch(() => {});
  })();
  return state;
}
