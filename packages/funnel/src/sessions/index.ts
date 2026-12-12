// Every top-level Claude Code and Codex session in a home, read whole (see read.ts), and the
// user's own notes to their AI (notes.ts). Only with "Learn from my AI sessions" on; the caller
// checks the switch.
import { basename } from 'node:path';
import { mapLimit } from '../util/exec.ts';
import { desktopDrivers, sessionFiles } from '../scanners/prompts.ts';
import {
  readClaudeSession,
  readCodexSession,
  type SessionMoment,
  type SessionStats
} from './read.ts';

export * from './read.ts';
export * from './notes.ts';
export * from './history.ts';

export interface Session {
  id: string;
  cli: 'claude' | 'codex';
  /** The project's readable name, from its folder (empty for Codex). */
  project: string;
  path: string;
  mtime: number;
  /** The byte offset to read from next time. */
  end: number;
  moments: SessionMoment[];
}

export interface SessionTotals extends SessionStats {
  files: number;
  automated: number;
  /** Claude app sessions another program steered or started, or with no record: not read. */
  steered: number;
  unreadable: number;
}

/**
 * Reads every session written since `since` (ms, default all). `from` gives a byte offset per
 * file path to start from, so a later read takes only what was added.
 */
export async function readSessions(
  home: string,
  opts: { since?: number; from?: Map<string, number> } = {}
): Promise<{ sessions: Session[]; totals: SessionTotals }> {
  const files = await sessionFiles(home, opts.since ?? 0);
  const drivers = await desktopDrivers(home);
  const totals: SessionTotals = {
    files: files.length,
    automated: 0,
    steered: 0,
    unreadable: 0,
    typed: 0,
    secret: 0,
    pasted: 0,
    injected: 0,
    unparsed: 0
  };
  const read = await mapLimit(files, 8, async (f): Promise<Session | null> => {
    const id = basename(f.path, '.jsonl');
    const from = opts.from?.get(f.path) ?? 0;
    let r;
    try {
      r =
        f.cli === 'claude'
          ? await readClaudeSession(f.path, from)
          : await readCodexSession(f.path, from);
    } catch {
      totals.unreadable++;
      return null;
    }
    if (r.automated) {
      totals.automated++;
      return null;
    }
    if (r.desktop && drivers.get(id) !== false) {
      totals.steered++;
      return null;
    }
    for (const k of ['typed', 'secret', 'pasted', 'injected', 'unparsed'] as const)
      totals[k] += r.stats[k];
    return {
      id,
      cli: f.cli,
      project: f.project,
      path: f.path,
      mtime: f.mtime,
      end: r.end,
      moments: r.moments
    };
  });
  return { sessions: read.filter((s): s is Session => s !== null), totals };
}
