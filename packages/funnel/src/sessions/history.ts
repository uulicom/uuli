// The prompt history each AI command line keeps, only with "Learn from my AI sessions" on
// (docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md).
// Claude Code deletes a whole session after 30 days by default, but keeps every line the user
// typed in `~/.claude*/history.jsonl` far longer; Codex keeps `~/.codex/history.jsonl`. Those
// lines have no AI side, so they give breadth over months where whole sessions give depth over
// weeks. Only lines the user typed are there (a session a program started writes none). A pasted
// block sits apart from the line, as "[Pasted text #1]", and is never read; slash commands and
// shell lines are counted, not kept. Read only: the caller guards every line before keeping it.
import { join } from 'node:path';
import { exists, list } from '../util/fs.ts';
import { projectWords } from '../scanners/agents.ts';
import { eachLine, ownText } from './read.ts';

export interface HistoryLine {
  /** When the user sent it (ISO). */
  at: string;
  text: string;
}

/** The lines one session's history holds, in order. The first is the ask; the rest steer it. */
export interface HistoryThread {
  /** The session's id, the same as its session file's name when that file still exists. */
  id: string;
  cli: 'claude' | 'codex';
  /** The project's readable name, from its folder ('home folder' when none). */
  project: string;
  lines: HistoryLine[];
}

export interface HistoryStats {
  /** History files read. */
  files: number;
  /** Lines kept. */
  typed: number;
  /** Slash commands and shell lines ("/clear", "!ls"): counted, not kept. */
  commands: number;
  /** Lines that were only a pasted block or an image. */
  pasted: number;
  secret: number;
  /** Lines from a session read whole instead (its file still exists). */
  inSessions: number;
  unparsed: number;
}

/** "[Pasted text #2 +40 lines]" and "[Image #1]": where a paste or an image sat in the line. */
const PLACEHOLDER = /\[(?:Pasted text|Image) #\d+[^\]]{0,40}\]/g;

/** A folder path as Claude Code names its project folders, so projectWords reads it. */
const asFolder = (path: string) => path.replace(/[/\\:.]/g, '-');

/** Every history file in a home: each Claude Code config folder's, then Codex's. */
async function historyFiles(home: string): Promise<{ path: string; cli: 'claude' | 'codex' }[]> {
  const out: { path: string; cli: 'claude' | 'codex' }[] = [];
  const entries = await list(home);
  if (entries.ok)
    for (const e of entries.entries) {
      if (!e.isDirectory() || !/^\.claude(?:$|[-_.])/.test(e.name)) continue;
      const path = join(home, e.name, 'history.jsonl');
      if (await exists(path)) out.push({ path, cli: 'claude' });
    }
  const codex = join(home, '.codex', 'history.jsonl');
  if (await exists(codex)) out.push({ path: codex, cli: 'codex' });
  return out;
}

/**
 * Reads every prompt history in a home. Lines from a session in `skip` are left out, since that
 * session is read whole with the AI's side. `since` (ms) leaves out older lines; `from` gives a
 * byte offset per file, so a later read takes only what was added.
 */
export async function readPromptHistory(
  home: string,
  opts: { since?: number; skip?: Set<string>; from?: Map<string, number> } = {}
): Promise<{ threads: HistoryThread[]; ends: Map<string, number>; stats: HistoryStats }> {
  const stats: HistoryStats = {
    files: 0,
    typed: 0,
    commands: 0,
    pasted: 0,
    secret: 0,
    inSessions: 0,
    unparsed: 0
  };
  const threads = new Map<string, HistoryThread>();
  const ends = new Map<string, number>();
  for (const f of await historyFiles(home)) {
    stats.files++;
    const end = await eachLine(f.path, opts.from?.get(f.path) ?? 0, (raw) => {
      if (!raw.trim()) return;
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(raw);
      } catch {
        stats.unparsed++;
        return 'hold';
      }
      const claude = f.cli === 'claude';
      const id = String((claude ? o.sessionId : o.session_id) ?? '');
      const display = String((claude ? o.display : o.text) ?? '');
      const ms = Number(o[claude ? 'timestamp' : 'ts']) * (claude ? 1 : 1000);
      if (!id || !display.trim() || !Number.isFinite(ms)) return;
      if (opts.since && ms < opts.since) return;
      if (opts.skip?.has(id)) {
        stats.inSessions++;
        return;
      }
      const trimmed = display.trim();
      if (trimmed.startsWith('/') || trimmed.startsWith('!')) {
        stats.commands++;
        return;
      }
      const own = ownText(display.replace(PLACEHOLDER, ' '));
      if (!own.ok) {
        if (own.why === 'secret') stats.secret++;
        else stats.pasted++;
        return;
      }
      stats.typed++;
      let t = threads.get(id);
      if (!t) {
        const project = typeof o.project === 'string' ? o.project : '';
        t = {
          id,
          cli: f.cli,
          project: (project && projectWords(asFolder(project), home)[0]) || 'home folder',
          lines: []
        };
        threads.set(id, t);
      }
      t.lines.push({ at: new Date(ms).toISOString(), text: own.text });
    });
    ends.set(f.path, end);
  }
  return { threads: [...threads.values()], ends, stats };
}
