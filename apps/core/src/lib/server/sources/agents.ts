// AI coding sessions, by project, never their content: Claude Code keeps a log per project folder
// (in every config folder), so a log written to is a session in that project. One event per
// project per hour, read every two minutes while the watcher collects.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Missed, ReadContext, UuliEvent } from '@uuli/contract';
import { isDenied, os } from '@uuli/platform';
import type { DayKind } from '../processors/moments.ts';
import { nowOrLater } from './jump.ts';
import type { JumpableSource } from './read.ts';

const SOURCE_ID = 'agents.sessions';
const EVERY_MINUTES = 2;

/** "-Users-sam-code-acme-web" to "acme/web": the project, readably. */
export function projectName(dir: string): string {
  const parts = dir
    .replace(/^-(?:Users|home)-[^-]+-/, '')
    .split('-')
    .filter(Boolean);
  const skip = new Set([
    'gitroot',
    'repositories',
    'code',
    'src',
    'projects',
    'dev',
    'Documents',
    'Desktop'
  ]);
  const kept = parts.filter((p) => !skip.has(p));
  return (kept.length ? kept : parts).slice(0, 2).join('/') || dir;
}

/** Notes `part` as unread when listing it failed; a missing folder is not a gap. */
function noteUnread(missed: Missed[], part: string, err: unknown): void {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
  missed.push({ part, why: isDenied(err) ? 'denied' : 'unreadable' });
}

/** Every Claude Code config folder's `projects` folder in this home. */
function projectRoots(home: string, missed: Missed[]): string[] {
  try {
    return readdirSync(home)
      .filter((d) => d === '.claude' || d.startsWith('.claude-'))
      .map((d) => join(home, d, 'projects'));
  } catch (e) {
    noteUnread(missed, home, e);
    return [];
  }
}

/** The latest write time of a session log in `folder`, up to `until`; 0 when none. */
function latestLog(folder: string, until: number, missed: Missed[]): number {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (e) {
    noteUnread(missed, folder, e);
    return 0;
  }
  let latest = 0;
  for (const f of names) {
    if (!f.endsWith('.jsonl')) continue;
    let mtimeMs: number;
    try {
      mtimeMs = statSync(join(folder, f)).mtimeMs;
    } catch (e) {
      noteUnread(missed, folder, e);
      continue;
    }
    // Whole milliseconds, as `until` is, or a log written in the read's own millisecond would
    // count as after it and be missed.
    const t = Math.floor(mtimeMs);
    if (t <= until) latest = Math.max(latest, t);
  }
  return latest;
}

export const agentsSource = {
  id: SOURCE_ID,
  reads: 'Which projects your AI coding sessions were in, by folder name, never what was said',
  runs: { everyMinutes: EVERY_MINUTES },
  async *read(ctx: ReadContext, since?: string): AsyncIterable<UuliEvent> {
    if (os === 'linux' ? ctx.switches.agents !== true : ctx.switches.agents === false) return;
    const until = ctx.now.getTime();
    const from = since ? new Date(since).getTime() : until - EVERY_MINUTES * 60_000;
    const missed: Missed[] = [];
    for (const root of projectRoots(ctx.home, missed)) {
      let dirs: string[];
      try {
        dirs = readdirSync(root);
      } catch (e) {
        // A config folder with no projects yet holds none; one that cannot be read is a gap.
        noteUnread(missed, root, e);
        continue;
      }
      for (const dir of dirs) {
        if (dir.includes('-tmp') || dir.includes('scratchpad')) continue;
        const latest = latestLog(join(root, dir), until, missed);
        if (latest === 0 || latest < from) continue;
        const at = new Date(latest).toISOString();
        yield {
          id: `${SOURCE_ID}:${dir}:${at.slice(0, 13)}`,
          at,
          seen: ctx.now.toISOString(),
          source: SOURCE_ID,
          kind: 'agent' satisfies DayKind,
          // The folder name is a handle, not body: the door's secret check would read it as a
          // random run and keep every session out. The user's rules still read both.
          handles: [dir],
          body: { project: projectName(dir) }
        };
      }
    }
    for (const m of missed) ctx.missed(m.part, m.why);
    // A folder left unread holds the cursor back, so the next read looks again.
    ctx.cursor(missed.length ? new Date(from).toISOString() : ctx.now.toISOString());
  },
  cursorNow: nowOrLater
} satisfies JumpableSource;
