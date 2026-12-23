// AI session activity, from file names and modified times.
// The counts never open a session file; only the AI prompts switch lets
// `prompts.ts` read what the user typed in them. Never a CLAUDE.md, MEMORY.md,
// any "memory" folder or ~/.codex/memories.
import { basename, join, sep } from 'node:path';
import { machine } from '@uuli/platform';
import type { RawItem } from '@uuli/contract';
import { mapLimit } from '../util/exec.ts';
import {
  DAY_MS,
  fmt,
  list,
  missedWhy,
  statOrNull,
  tildePath,
  type ListFailure
} from '../util/fs.ts';
import { GENERIC_PATH_WORDS, STOP_WORDS } from '../tokens.ts';
import type { ScanContext, Scanner } from '../types.ts';
import { AI_FOLDERS } from '../util/never-read.ts';
import { LOCAL_APPS, localSessions } from './local-sessions.ts';
import { readPrompts, readTurns, type TurnStats } from './prompts.ts';

interface SessionFile {
  path: string;
  /** When it was last written: the session's last activity, which the 30 days are read by. */
  mtime: number;
  /** When it was made, which is when the session started; the modified time off a system without one. */
  birth: number;
  nested: boolean;
}

/**
 * Session files under `dir`, with modified and creation times, never opened. A folder that cannot
 * be listed goes to `missed` with why, so the counts can say they are not whole.
 */
async function sessionFiles(
  dir: string,
  depth: number,
  maxDepth: number,
  missed: (dir: string, failure: ListFailure) => void
): Promise<SessionFile[]> {
  const r = await list(dir);
  if (!r.ok) {
    missed(dir, r.reason);
    return [];
  }
  const out: SessionFile[] = [];
  const subdirs: string[] = [];
  for (const e of r.entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (!AI_FOLDERS.has(e.name.toLowerCase()) && depth < maxDepth) subdirs.push(path);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push({ path, mtime: 0, birth: 0, nested: depth > 0 });
    }
  }
  await mapLimit(out, 32, async (f) => {
    const st = await statOrNull(f.path);
    f.mtime = st?.mtimeMs ?? 0;
    // Linux may give no creation time, as 0.
    f.birth = st?.birthtimeMs || f.mtime;
  });
  const nested = await mapLimit(subdirs, 8, (d) => sessionFiles(d, depth + 1, maxDepth, missed));
  return out.concat(nested.flat());
}

/**
 * Claude Code names a project folder after its path with "/" and "." as "-":
 * "-Users-ana-gitroot-tidewick-repositories-platform". Gives ["tidewick"]. On Windows "\" and
 * ":" become "-" too: "C:\Users\ana" is "C--Users-ana".
 */
export function projectWords(folder: string, home: string): string[] {
  const homePrefix = home.replace(/[/\\:.]/g, '-');
  const rest = folder.startsWith(homePrefix) ? folder.slice(homePrefix.length) : folder;
  const user = basename(home).toLowerCase();
  const out: string[] = [];
  for (const raw of rest.toLowerCase().split('-')) {
    if (raw.length < 3 || raw === user || GENERIC_PATH_WORDS.has(raw) || STOP_WORDS.has(raw))
      continue;
    if (!/[a-z]/.test(raw) || /^[0-9a-f]{8,}$/.test(raw)) continue;
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

/**
 * Agent sessions in 30 days: the sum of each agent's total. A project's sessions are already in
 * its agent's total, so they are never added again.
 */
export function agentSessions(items: RawItem[]): number {
  return items
    .filter((i) => i.kind === 'agent')
    .reduce((n, i) => n + Number(i.facts?.sessions30d ?? 0), 0);
}

function emptyHours(): Record<string, number> {
  const h: Record<string, number> = {};
  for (let i = 0; i < 24; i++) h[`h${String(i).padStart(2, '0')}`] = 0;
  return h;
}

export const agentsScanner: Scanner = {
  kind: 'agents',
  label: 'AI agents',
  reads: `Session counts from file dates for Claude Code, Codex, Grok Build, Cursor, Antigravity and ChatGPT Desktop. ChatGPT Desktop gives dates only. With AI prompts on, the first thing you typed in each session, read on this ${machine} only.`,
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const cutoff = ctx.now.getTime() - 30 * DAY_MS;
    const items: RawItem[] = [];
    // What the user typed: every turn with every message on, else each first prompt. Read first,
    // so each project below is built with its typed counts.
    const local = await localSessions(ctx.home);
    let typed: RawItem[] = [];
    let byFolder: TurnStats['byFolder'] = {};
    if (ctx.deep.aiPrompts && ctx.deep.aiTurns) {
      const read = await readTurns(ctx, local);
      typed = read.items;
      byFolder = read.stats.byFolder;
    } else if (ctx.deep.aiPrompts) typed = (await readPrompts(ctx, local)).items;
    else ctx.log('prompts skipped (AI prompts switch is off)');
    const hours = emptyHours();
    let hourTotal = 0;
    // A session's hour is when it started, not when it was last written.
    const addHour = (f: Pick<SessionFile, 'birth'>) => {
      hours[`h${String(new Date(f.birth).getHours()).padStart(2, '0')}`]++;
      hourTotal++;
    };
    // A folder that is not there has nothing to miss; one Uuli cannot list does.
    const missed = (dir: string, failure: ListFailure) => {
      const why = missedWhy(failure);
      if (why) ctx.missed(tildePath(dir, ctx.home), why);
    };

    // Claude Code: every ~/.claude* folder with a projects folder.
    const homeList = await list(ctx.home);
    const profiles = homeList.ok
      ? homeList.entries
          .filter((e) => e.isDirectory() && /^\.claude(?:$|[-_.])/.test(e.name))
          .map((e) => join(ctx.home, e.name))
      : [];
    const projects = new Map<
      string,
      { sessions: number; subagents: number; profiles: Set<string>; last: number }
    >();
    let claudeProfiles = 0;
    for (const profile of profiles) {
      const projectsDir = join(profile, 'projects');
      const r = await list(projectsDir);
      if (!r.ok) {
        missed(projectsDir, r.reason);
        continue;
      }
      claudeProfiles++;
      for (const e of r.entries) {
        if (!e.isDirectory() || AI_FOLDERS.has(e.name.toLowerCase())) continue;
        const files = await sessionFiles(join(projectsDir, e.name), 0, 3, missed);
        const recent = files.filter((f) => f.mtime >= cutoff && f.mtime <= ctx.now.getTime());
        if (recent.length === 0) continue;
        // Worktree sessions count toward the project they branch from.
        const key = e.name.replace(/--claude-worktrees-.*$/, '');
        const p = projects.get(key) ?? {
          sessions: 0,
          subagents: 0,
          profiles: new Set<string>(),
          last: 0
        };
        for (const f of recent) {
          if (f.nested) {
            if (f.path.includes(`${sep}subagents${sep}`)) p.subagents++;
          } else {
            p.sessions++;
            addHour(f);
          }
          p.last = Math.max(p.last, f.mtime);
        }
        p.profiles.add(tildePath(profile, ctx.home));
        projects.set(key, p);
      }
    }

    let claudeSessions = 0;
    let claudeSubagents = 0;
    for (const [folder, p] of projects) {
      claudeSessions += p.sessions;
      claudeSubagents += p.subagents;
      const words = projectWords(folder, ctx.home);
      const label = words[0] ?? 'home folder';
      // Kept per project, on the item memory stores, only with every message on.
      const turns = byFolder[folder];
      items.push({
        source: 'agents',
        kind: 'agent-project',
        key: folder,
        label,
        text: `${fmt(p.sessions)} Claude Code sessions in ${label} in the last 30 days, plus ${fmt(p.subagents)} subagent runs${turns?.turns ? `, ${fmt(turns.turns)} messages you typed` : ''}.`,
        weight: p.sessions,
        at: new Date(p.last).toISOString(),
        facts: {
          sessions30d: p.sessions,
          subagents30d: p.subagents,
          profiles: p.profiles.size,
          ...(turns ? { turns30d: turns.turns, prs30d: turns.prs } : {})
        },
        tokens: words
      });
    }
    items.sort((a, b) => b.weight - a.weight);

    if (claudeProfiles > 0) {
      items.push({
        source: 'agents',
        kind: 'agent',
        key: 'claude-code',
        label: 'Claude Code',
        text: `${fmt(claudeSessions)} Claude Code sessions and ${fmt(claudeSubagents)} subagent runs in the last 30 days, across ${fmt(projects.size)} projects.`,
        weight: claudeSessions,
        facts: {
          sessions30d: claudeSessions,
          subagents30d: claudeSubagents,
          projects30d: projects.size,
          profiles: claudeProfiles
        },
        tokens: ['claude']
      });
    }

    // Codex: dated session files under ~/.codex/sessions. Never ~/.codex/memories.
    const codexFiles = await sessionFiles(join(ctx.home, '.codex', 'sessions'), 0, 4, missed);
    if (codexFiles.length > 0) {
      const recent = codexFiles.filter((f) => f.mtime >= cutoff && f.mtime <= ctx.now.getTime());
      for (const f of recent) addHour(f);
      items.push({
        source: 'agents',
        kind: 'agent',
        key: 'codex',
        label: 'Codex',
        text: `${fmt(recent.length)} Codex sessions in the last 30 days.`,
        weight: recent.length,
        facts: { sessions30d: recent.length },
        tokens: ['codex']
      });
    }

    // Each Grok session has several logs. Count just one file per session, without opening it.
    const grokFiles = (
      await sessionFiles(join(ctx.home, '.grok', 'sessions'), 0, 2, missed)
    ).filter((f) => basename(f.path) === 'chat_history.jsonl');
    if (grokFiles.length) {
      const recent = grokFiles.filter((f) => f.mtime >= cutoff && f.mtime <= ctx.now.getTime());
      for (const f of recent) addHour(f);
      items.push({
        source: 'agents',
        kind: 'agent',
        key: 'grok',
        label: 'Grok Build',
        text: fmt(recent.length) + ' Grok Build sessions in the last 30 days.',
        weight: recent.length,
        facts: { sessions30d: recent.length },
        tokens: ['grok']
      });
    }

    for (const [key, label] of Object.entries(LOCAL_APPS)) {
      const recent = local.filter(
        (f) => f.cli === key && f.mtime >= cutoff && f.mtime <= ctx.now.getTime()
      );
      if (!recent.length) continue;
      recent.forEach(addHour);
      items.push({
        source: 'agents',
        kind: 'agent',
        key,
        label,
        text: `${fmt(recent.length)} ${label} sessions in the last 30 days.`,
        weight: recent.length,
        facts: { sessions30d: recent.length },
        tokens: [label.toLowerCase()]
      });
    }

    if (hourTotal > 0) {
      const peak = Object.entries(hours)
        .sort((a, b) => b[1] - a[1])[0][0]
        .slice(1);
      items.push({
        source: 'agents',
        kind: 'rhythm',
        key: 'agent-hours',
        label: 'Agent session hours',
        text: `Your ${fmt(hourTotal)} AI agent sessions in 30 days peak at ${peak}:00.`,
        weight: hourTotal,
        facts: hours
      });
    }

    items.push(...typed);
    return items;
  },
  summarize(items) {
    const sessions = agentSessions(items);
    const prompts = items.filter((i) => i.kind === 'prompt');
    if (prompts.length === 0) return `Counted ${fmt(sessions)} agent sessions`;
    // Only the every-turn reader counts a session's turns.
    const everyTurn = prompts.some((i) => i.facts?.turns !== undefined);
    return everyTurn
      ? `Counted ${fmt(sessions)} agent sessions and read what you typed in ${fmt(prompts.length)} of them`
      : `Counted ${fmt(sessions)} agent sessions and read ${fmt(prompts.length)} first prompts`;
  }
};
