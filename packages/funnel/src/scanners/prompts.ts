// What the user typed in each of their own AI sessions. With
// the AI prompts switch on, only the first prompt: each session file is streamed
// line by line and closed as soon as it is found. With every message on as well,
// each typed turn: the file is read to its end, and only the user's own typed
// lines are kept, never a reply, a tool's output, an attachment or a long paste.
// Skip sessions the Claude app marks as steered or started by another program.
// Never reads a CLAUDE.md, MEMORY.md or any memory folder.
import { createReadStream } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { dateWords, dayOf, type RawItem } from '@uuli/contract';
import { mapLimit } from '../util/exec.ts';
import { DAY_MS, fmt, list, statOrNull } from '../util/fs.ts';
import { AI_FOLDERS } from '../util/never-read.ts';
import { scrub } from '../writing/read.ts';
import type { ScanContext } from '../types.ts';
import {
  LOCAL_APPS,
  SESSION_ID,
  localPath,
  localSessions,
  type LocalSession
} from './local-sessions.ts';
import { projectWords } from './agents.ts';

export const PROMPT_CHARS = 500;
/** How far a session is read for its first prompt: past this, the session has none. */
const FIRST_PROMPT_LIMITS = { lines: 400, bytes: 4 * 1024 * 1024 };
/** Every typed turn can come late in a long session, so its read has no limit. */
const WHOLE_FILE = { lines: Infinity, bytes: Infinity };

/** Joins a session's typed turns in one body; the topic stage splits on it. */
export const TURN_SEP = '\u001e';
/** A longer turn is a paste, not something typed: skipped whole. */
export const TURN_MAX_CHARS = 2000;

export type FirstPrompt =
  | { ok: true; text: string; project?: string; desktop: boolean }
  | { ok: false; why: 'none' | 'automated' | 'unreadable' };

/** Calls `onLine` for each line until it returns true or a limit is reached, then closes the file. */
async function streamUntil(
  path: string,
  onLine: (line: string) => boolean,
  limits = FIRST_PROMPT_LIMITS
): Promise<boolean> {
  const stream = createReadStream(path, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lines = 0;
  try {
    for await (const line of rl) {
      if (onLine(line)) return true;
      if (++lines >= limits.lines || stream.bytesRead > limits.bytes) return false;
    }
    return false;
  } finally {
    rl.close();
    stream.destroy();
  }
}

/** Prompt text with injected reminder blocks removed and whitespace collapsed. */
export function cleanPrompt(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Wrappers, slash commands and notices, which are not something the user wrote. */
export function notTyped(text: string): boolean {
  return (
    text === '' || text.startsWith('<') || /^caveat:/i.test(text) || text.startsWith('# AGENTS.md')
  );
}

function textOf(content: unknown, partType: string): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  for (const part of content as { type?: string; text?: unknown }[]) {
    if (part?.type === partType && typeof part.text === 'string') {
      const t = cleanPrompt(part.text);
      if (!notTyped(t)) return t;
    }
  }
  return '';
}

/** One line of a session file as an object, or null for a line that is not one. */
function parseLine(line: string): Record<string, unknown> | null {
  try {
    const j: unknown = JSON.parse(line);
    return typeof j === 'object' && j !== null ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Who started a Claude Code session, from one of its user lines: a program (the
 * SDK, other tools), the Claude app, or the user at a terminal. A line with no
 * entrypoint is from a version that did not write one, run at a terminal.
 */
function claudeEntry(j: Record<string, unknown>): 'automated' | 'desktop' | 'cli' {
  if (typeof j.entrypoint !== 'string' || j.entrypoint === 'cli') return 'cli';
  return j.entrypoint === 'claude-desktop' ? 'desktop' : 'automated';
}

/**
 * The first prompt in a Claude Code session. Sessions started by a program
 * (the SDK, other tools) are skipped: the user did not type them. One run in
 * the Claude app is marked `desktop`: the app also runs sessions another
 * program drives, and only its record of the session tells them apart.
 */
export async function firstClaudePrompt(path: string): Promise<FirstPrompt> {
  let result: FirstPrompt = { ok: false, why: 'none' };
  let desktop = false;
  try {
    await streamUntil(path, (line) => {
      if (!line.includes('"user"')) return false;
      const j = parseLine(line);
      if (j?.type !== 'user') return false;
      const entry = claudeEntry(j);
      if (entry === 'automated') {
        result = { ok: false, why: 'automated' };
        return true;
      }
      if (entry === 'desktop') desktop = true;
      if (j.isMeta || j.isSidechain || j.isCompactSummary) return false;
      const msg = j.message as { content?: unknown } | undefined;
      const text = cleanPrompt(textOf(msg?.content, 'text'));
      if (notTyped(text)) return false;
      result = { ok: true, text, desktop };
      return true;
    });
  } catch {
    return { ok: false, why: 'unreadable' };
  }
  return result;
}

/**
 * A Codex session a program started (`codex exec`, a script or another tool), not one the user
 * typed in: its first line, `session_meta`, says so. Interactive Codex says `cli`
 * (the TUI) or names the app it ran in.
 */
export function codexStartedByProgram(meta: Record<string, unknown>): boolean {
  return meta.originator === 'codex_exec' || meta.source === 'exec';
}

/** The first prompt in a Codex session, and the name of the folder it ran in. */
export async function firstCodexPrompt(path: string): Promise<FirstPrompt> {
  let result: FirstPrompt = { ok: false, why: 'none' };
  let project: string | undefined;
  try {
    await streamUntil(path, (line) => {
      let j: { type?: string; payload?: Record<string, unknown> };
      try {
        j = JSON.parse(line) as typeof j;
      } catch {
        return false;
      }
      const p = j.payload ?? {};
      if (j.type === 'session_meta') {
        if (codexStartedByProgram(p)) {
          result = { ok: false, why: 'automated' };
          return true;
        }
        if (typeof p.cwd === 'string') project = basename(p.cwd);
        return false;
      }
      let text = '';
      if (j.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string')
        text = cleanPrompt(p.message);
      else if (j.type === 'response_item' && p.type === 'message' && p.role === 'user')
        text = textOf(p.content, 'input_text');
      if (notTyped(text)) return false;
      result = { ok: true, text, project, desktop: false };
      return true;
    });
  } catch {
    return { ok: false, why: 'unreadable' };
  }
  return result;
}

/** Trims to the cap on a word boundary where one is near. */
export function trimPrompt(text: string, cap = PROMPT_CHARS): string {
  if (text.length <= cap) return text;
  const cut = text.slice(0, cap);
  const space = cut.lastIndexOf(' ');
  return (space > cap * 0.8 ? cut.slice(0, space) : cut).trimEnd();
}

export interface SessionFile {
  path: string;
  mtime: number;
  project: string;
  /** The Claude projects folder, keyed as the agents scanner keys its projects; '' for Codex. */
  folder: string;
  cli: 'claude' | 'codex';
}
type Interactive = Omit<SessionFile, 'cli'> & {
  cli: 'grok' | 'agy' | 'cursor';
  interactive: { id: string; turns: string[] };
};
type PromptSession = SessionFile | Interactive;

// Grok and Antigravity CLI keep interactive prompts in shared logs. A second
// prompt cannot stand in for a first prompt that predates the scan.
function promptLog(cli: 'grok' | 'agy', cutoff: number, now: number, whole: boolean) {
  const sessions = new Map<string, Interactive>();
  return {
    add(path: string, id: string, project: string, mtime: number, raw: string) {
      if (!SESSION_ID.test(id) || !Number.isFinite(mtime) || mtime > now) return;
      const text = typedText(cleanPrompt(raw));
      if (!text || text.startsWith('/')) return;
      const prior = sessions.get(id);
      if (prior) {
        prior.mtime = Math.max(prior.mtime, mtime);
        if (whole && mtime >= cutoff) prior.interactive.turns.push(text);
      } else {
        sessions.set(id, {
          cli,
          path,
          folder: '',
          project,
          mtime,
          interactive: { id, turns: mtime >= cutoff ? [text] : [] }
        });
      }
    },
    kept: () => [...sessions.values()].filter((s) => s.interactive.turns.length)
  };
}

// Only Grok's interactive prompt log records typed turns. Skip its raw chat, agent and shell logs.
async function grokSessions(
  home: string,
  cutoff: number,
  now: number,
  whole: boolean
): Promise<PromptSession[]> {
  const root = join(home, '.grok', 'sessions');
  for (const path of [join(home, '.grok'), root])
    if (!(await lstat(path).catch(() => null))?.isDirectory()) return [];
  const folders = await list(root);
  if (!folders.ok) return [];
  const out = promptLog('grok', cutoff, now, whole);
  for (const folder of folders.entries) {
    if (!folder.isDirectory() || AI_FOLDERS.has(folder.name.toLowerCase())) continue;
    const path = join(root, folder.name, 'prompt_history.jsonl');
    if (!(await lstat(path).catch(() => null))?.isFile()) continue;
    let project = 'home folder';
    try {
      const decoded = decodeURIComponent(folder.name);
      if (decoded !== home && decoded.startsWith(home + '/')) project = basename(decoded);
    } catch {
      /* A malformed folder name gives no project. */
    }
    try {
      await streamUntil(
        path,
        (line) => {
          const j = parseLine(line);
          if (
            !j ||
            j.is_bash !== false ||
            typeof j.prompt !== 'string' ||
            typeof j.timestamp !== 'string' ||
            typeof j.session_id !== 'string'
          )
            return false;
          out.add(path, j.session_id, project, Date.parse(j.timestamp), j.prompt);
          return false;
        },
        WHOLE_FILE
      );
    } catch {
      /* A rotating log can disappear during discovery. */
    }
  }
  return out.kept();
}

// Cursor labels the user's typed part separately from editor context. Antigravity's
// interactive history excludes headless runs, which also appear as users in transcripts.
async function interactiveSessions(
  ctx: ScanContext,
  local: LocalSession[],
  cutoff: number,
  whole: boolean
): Promise<PromptSession[]> {
  const now = ctx.now.getTime();
  const sessions: PromptSession[] = [];
  for (const file of local) {
    if (file.cli !== 'cursor' || file.mtime < cutoff || file.mtime > now) continue;
    const turns: string[] = [];
    try {
      await streamUntil(
        file.path,
        (line) => {
          const j = parseLine(line);
          if (j?.role !== 'user' || j.isMeta || j.isSidechain) return false;
          const message = j.message as { content?: unknown } | undefined;
          const raw = textParts(message?.content).match(
            /<user_query>([\s\S]*?)<\/user_query>/
          )?.[1];
          const text = raw && typedText(raw);
          if (!text || text.startsWith('/')) return false;
          turns.push(text);
          return !whole;
        },
        whole ? WHOLE_FILE : FIRST_PROMPT_LIMITS
      );
    } catch {
      continue;
    }
    if (turns.length)
      sessions.push({
        cli: 'cursor',
        path: file.path,
        folder: '',
        mtime: file.mtime,
        project: projectWords(file.project, ctx.home)[0] ?? 'home folder',
        interactive: { id: file.id, turns }
      });
  }

  const path = await localPath(ctx.home, '.gemini', 'antigravity-cli', 'history.jsonl');
  if (!path || !(await lstat(path).catch(() => null))?.isFile()) return sessions;
  const log = promptLog('agy', cutoff, now, whole);
  try {
    await streamUntil(
      path,
      (line) => {
        const entry = parseLine(line);
        if (
          !entry ||
          typeof entry.conversationId !== 'string' ||
          typeof entry.display !== 'string' ||
          entry.is_bash ||
          entry.headless
        )
          return false;
        const mtime =
          typeof entry.timestamp === 'number'
            ? entry.timestamp
            : Date.parse(String(entry.timestamp));
        const project =
          typeof entry.workspace === 'string' && entry.workspace.startsWith(ctx.home + '/')
            ? basename(entry.workspace)
            : 'home folder';
        log.add(path, entry.conversationId, project, mtime, entry.display);
        return false;
      },
      WHOLE_FILE
    );
  } catch {
    // The log may rotate during discovery.
  }
  return [...sessions, ...log.kept()];
}

/** Top-level session files only: subagent runs were written by an agent, not the user. */
async function claudeSessions(home: string, cutoff: number): Promise<SessionFile[]> {
  const out: SessionFile[] = [];
  const homeList = await list(home);
  if (!homeList.ok) return out;
  for (const e of homeList.entries) {
    if (!e.isDirectory() || !/^\.claude(?:$|[-_.])/.test(e.name)) continue;
    const projectsDir = join(home, e.name, 'projects');
    const projects = await list(projectsDir);
    if (!projects.ok) continue;
    for (const p of projects.entries) {
      if (!p.isDirectory() || AI_FOLDERS.has(p.name.toLowerCase())) continue;
      const dir = join(projectsDir, p.name);
      const files = await list(dir);
      if (!files.ok) continue;
      const folder = p.name.replace(/--claude-worktrees-.*$/, '');
      const project = projectWords(folder, home)[0] ?? 'home folder';
      for (const f of files.entries) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        out.push({ path: join(dir, f.name), mtime: 0, project, folder, cli: 'claude' });
      }
    }
  }
  await mapLimit(out, 32, async (f) => {
    f.mtime = (await statOrNull(f.path))?.mtimeMs ?? 0;
  });
  return out.filter((f) => f.mtime >= cutoff);
}

/** Every top-level Claude Code and Codex session file written since `cutoff` (ms). */
export async function sessionFiles(home: string, cutoff: number): Promise<SessionFile[]> {
  return [...(await claudeSessions(home, cutoff)), ...(await codexSessions(home, cutoff))];
}

async function codexSessions(home: string, cutoff: number): Promise<SessionFile[]> {
  const out: SessionFile[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const r = await list(dir);
    if (!r.ok) return;
    for (const e of r.entries) {
      const path = join(dir, e.name);
      if (e.isDirectory() && depth < 4 && !AI_FOLDERS.has(e.name.toLowerCase()))
        await walk(path, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl'))
        out.push({ path, mtime: 0, project: '', folder: '', cli: 'codex' });
    }
  };
  await walk(join(home, '.codex', 'sessions'), 0);
  await mapLimit(out, 32, async (f) => {
    f.mtime = (await statOrNull(f.path))?.mtimeMs ?? 0;
  });
  return out.filter((f) => f.mtime >= cutoff);
}

// The Claude app keeps one record per Claude Code session it ran, two folders
// below this one. Only those records are opened: the rest of the app's folder
// holds its own settings.
const DESKTOP_RECORDS = ['Library', 'Application Support', 'Claude', 'claude-code-sessions'];
const MAX_RECORD_BYTES = 256 * 1024;

async function subfolders(dir: string): Promise<string[]> {
  const r = await list(dir);
  if (!r.ok) return [];
  return r.entries
    .filter((e) => e.isDirectory() && !AI_FOLDERS.has(e.name.toLowerCase()))
    .map((e) => join(dir, e.name));
}

/**
 * One record's session id and whether another program drove that session.
 * A missing, renamed or unreadable record says nothing about the driver.
 */
async function driverOf(path: string): Promise<{ id: string; driven: boolean } | null> {
  let raw: string;
  try {
    const file = await open(path, 'r');
    try {
      const buf = Buffer.alloc(MAX_RECORD_BYTES + 1);
      const { bytesRead } = await file.read(buf, 0, buf.length, 0);
      if (bytesRead > MAX_RECORD_BYTES) return null;
      raw = buf.toString('utf8', 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof j !== 'object' || j === null) return null;
  const r = j as Record<string, unknown>;
  if (typeof r.cliSessionId !== 'string') return null;
  const spawned = typeof r.spawnedFrom === 'string' ? !!r.spawnedFrom.trim() : !!r.spawnedFrom;
  return { id: r.cliSessionId, driven: r.steeredByRemoteClient === true || spawned };
}

/**
 * For each Claude Code session the Claude app ran, whether another program
 * steered or started it. Only those two facts are kept from each record.
 */
export async function desktopDrivers(home: string): Promise<Map<string, boolean>> {
  const records: string[] = [];
  for (const dir of await subfolders(join(home, ...DESKTOP_RECORDS))) {
    for (const sub of await subfolders(dir)) {
      const files = await list(sub);
      if (!files.ok) continue;
      for (const f of files.entries)
        if (f.isFile() && /^local_.*\.json$/.test(f.name)) records.push(join(sub, f.name));
    }
  }
  const drivers = new Map<string, boolean>();
  await mapLimit(records, 16, async (path) => {
    const d = await driverOf(path);
    // A session with two records counts as driven when either one says so.
    if (d) drivers.set(d.id, d.driven || drivers.get(d.id) === true);
  });
  return drivers;
}

export interface PromptStats {
  sessions: number;
  kept: number;
  secret: number;
  automated: number;
  steered: number;
  none: number;
}

/** The session files of the last 60 days, and which Claude app sessions another program drove. */
async function recentSessions(
  ctx: ScanContext,
  whole = false,
  local?: LocalSession[]
): Promise<{ sessions: PromptSession[]; drivers: Map<string, boolean> }> {
  const cutoff = ctx.now.getTime() - 60 * DAY_MS;
  const sessions = [
    ...(await claudeSessions(ctx.home, cutoff)),
    ...(await codexSessions(ctx.home, cutoff)),
    ...(await grokSessions(ctx.home, cutoff, ctx.now.getTime(), whole)),
    ...(await interactiveSessions(ctx, local ?? (await localSessions(ctx.home)), cutoff, whole))
  ].filter((s) => s.mtime <= ctx.now.getTime() + DAY_MS);
  return { sessions, drivers: await desktopDrivers(ctx.home) };
}

/** The session's id: its file name. The Claude app's records name a session by it. */
const sessionId = (s: PromptSession) =>
  'interactive' in s ? s.interactive.id : basename(s.path, '.jsonl');

/** Only an explicit record disqualifies a Claude app session. */
const steered = (s: PromptSession, desktop: boolean, drivers: Map<string, boolean>) =>
  desktop && drivers.get(sessionId(s)) === true;

/**
 * The one 'prompt' item a session gives, whichever reader read it. Its day is said in words
 * against the scan's `now` ("25 Nov", the year only outside the scan's), as every date is shown.
 */
function promptItem(
  s: PromptSession,
  now: Date,
  project: string,
  body: string,
  facts: Record<string, string | number> = {}
): RawItem {
  const cli = { claude: 'Claude Code', grok: 'Grok Build', codex: 'Codex', ...LOCAL_APPS }[s.cli];
  const when = dateWords(dayOf(new Date(s.mtime)), now);
  return {
    source: 'agents',
    kind: 'prompt',
    key: `${s.cli}:${sessionId(s)}`,
    label: `${cli} session in ${project}, ${when}`,
    text: `A ${cli} session in ${project} on ${when}.`,
    weight: 1,
    at: new Date(s.mtime).toISOString(),
    facts: { project, cli: s.cli, app: cli, ...facts },
    tokens: [s.cli, ...(project !== 'home folder' ? [project.toLowerCase()] : [])],
    body
  };
}

/** One 'prompt' item per session from the last 60 days that the user started by typing. */
export async function readPrompts(
  ctx: ScanContext,
  local?: LocalSession[]
): Promise<{ items: RawItem[]; stats: PromptStats }> {
  const { sessions, drivers } = await recentSessions(ctx, false, local);
  const stats: PromptStats = {
    sessions: sessions.length,
    kept: 0,
    secret: 0,
    automated: 0,
    steered: 0,
    none: 0
  };
  const items = await mapLimit(sessions, 16, async (s): Promise<RawItem | null> => {
    const first: FirstPrompt =
      'interactive' in s
        ? { ok: true, desktop: false, text: s.interactive.turns[0] }
        : s.cli === 'claude'
          ? await firstClaudePrompt(s.path)
          : await firstCodexPrompt(s.path);
    if (!first.ok) {
      if (first.why === 'automated') stats.automated++;
      else stats.none++;
      return null;
    }
    if (steered(s, first.desktop, drivers)) {
      stats.steered++;
      return null;
    }
    stats.kept++;
    return promptItem(
      s,
      ctx.now,
      s.project || first.project || 'home folder',
      trimPrompt(first.text)
    );
  });
  ctx.log(
    `prompts: ${fmt(stats.kept)} kept of ${fmt(stats.sessions)} sessions; ${fmt(stats.automated)} started by a program, ${fmt(stats.steered)} in the Claude app steered or started by another program, ${fmt(stats.none)} with no typed prompt`
  );
  return { items: items.filter((i): i is RawItem => i !== null), stats };
}

// Every `<tag>...</tag>` block: wrappers Claude Code adds around commands, their
// arguments and output, reminders and pasted files. None of it was typed.
const TAG_BLOCK = /<([a-z][\w-]*)>[\s\S]*?<\/\1>/g;
const INTERRUPTED = '[Request interrupted by user]';

/** What the user typed in one turn, or '' for a turn that holds nothing they typed. */
function typedText(raw: string): string {
  const text = raw
    .replace(TAG_BLOCK, ' ')
    // The separator the body joins turns with is not whitespace to the pattern below, and a turn
    // holding one would split in two.
    .replaceAll(TURN_SEP, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return notTyped(text) || text === INTERRUPTED ? '' : text;
}

/** The text parts of a Claude message, joined. Typed text alone may be stored as a plain string. */
function textParts(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as { type?: unknown; text?: unknown }[])
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join(' ');
}

interface SessionTurns {
  turns: string[];
  /** Pull requests the session opened or linked, as "repository#number". */
  prs: Set<string>;
  desktop: boolean;
  project?: string;
}

/**
 * Every typed turn of a Claude Code session, to its end, and its pull requests. A line counts
 * only when the user typed it: not a meta line, a subagent's, a compact summary or a tool's
 * result. Null for a session a program started.
 */
async function claudeTurns(path: string): Promise<SessionTurns | null> {
  const out: SessionTurns = { turns: [], prs: new Set(), desktop: false };
  let automated = false;
  await streamUntil(
    path,
    (line) => {
      // Most lines are replies and tool output: parse only the two kinds read here.
      if (!line.includes('"user"') && !line.includes('"pr-link"')) return false;
      const j = parseLine(line);
      if (j?.type === 'pr-link') {
        if (typeof j.prRepository === 'string' && j.prNumber !== undefined)
          out.prs.add(`${j.prRepository}#${String(j.prNumber)}`);
        return false;
      }
      if (j?.type !== 'user') return false;
      const entry = claudeEntry(j);
      if (entry === 'automated') {
        automated = true;
        return true;
      }
      if (entry === 'desktop') out.desktop = true;
      if (j.isMeta || j.isSidechain || j.isCompactSummary || 'toolUseResult' in j) return false;
      const msg = j.message as { content?: unknown } | undefined;
      const text = typedText(textParts(msg?.content));
      if (text) out.turns.push(text);
      return false;
    },
    WHOLE_FILE
  );
  return automated ? null : out;
}

/**
 * Every typed turn of a Codex session: its user messages as Codex shows them. Never its
 * `response_item` user messages, which also carry the context Codex adds. Null for a session a
 * program started (`codexStartedByProgram`).
 */
async function codexTurns(path: string): Promise<SessionTurns | null> {
  const out: SessionTurns = { turns: [], prs: new Set(), desktop: false };
  let automated = false;
  await streamUntil(
    path,
    (line) => {
      const j = parseLine(line);
      const p =
        typeof j?.payload === 'object' && j.payload !== null
          ? (j.payload as Record<string, unknown>)
          : {};
      if (j?.type === 'session_meta' && codexStartedByProgram(p)) {
        automated = true;
        return true;
      }
      if (j?.type === 'session_meta' && typeof p.cwd === 'string') out.project = basename(p.cwd);
      if (j?.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') {
        const text = typedText(p.message);
        if (text) out.turns.push(text);
      }
      return false;
    },
    WHOLE_FILE
  );
  return automated ? null : out;
}

export interface TurnStats {
  /** Sessions with at least one typed turn. */
  sessions: number;
  typed: number;
  kept: number;
  long: number;
  secret: number;
  /** Distinct pull requests, summed over sessions. */
  prs: number;
  /**
   * Claude sessions of the last 30 days, summed by projects folder as the agents scanner keys its
   * projects: typed turns, and distinct pull requests in the folder.
   */
  byFolder: Record<string, { turns: number; prs: number }>;
}

/**
 * One 'prompt' item per session from the last 60 days that the user typed in, with every typed
 * turn: the same sessions and the same item as `readPrompts`, its body the kept turns joined by
 * `TURN_SEP`. A turn over `TURN_MAX_CHARS` is counted and
 * skipped; every other turn is kept as typed, however short. Its counts (`turns`, `prs`) are
 * facts of a body item, so they reach the topic stage and never memory.
 */
export async function readTurns(
  ctx: ScanContext,
  local?: LocalSession[]
): Promise<{ items: RawItem[]; stats: TurnStats }> {
  const { sessions, drivers } = await recentSessions(ctx, true, local);
  const monthAgo = ctx.now.getTime() - 30 * DAY_MS;
  const stats: TurnStats = {
    sessions: 0,
    typed: 0,
    kept: 0,
    long: 0,
    secret: 0,
    prs: 0,
    byFolder: {}
  };
  const folderPrs = new Map<string, Set<string>>();
  const items = await mapLimit(sessions, 16, async (s): Promise<RawItem | null> => {
    let read: SessionTurns | null;
    try {
      read =
        'interactive' in s
          ? {
              desktop: false,
              turns: s.interactive.turns,
              prs: new Set<string>(),
              project: s.project
            }
          : s.cli === 'claude'
            ? await claudeTurns(s.path)
            : await codexTurns(s.path);
    } catch {
      // A file that went or cannot be read gives nothing; the rest of the scan goes on.
      return null;
    }
    if (!read || steered(s, read.desktop, drivers)) return null;
    const kept: string[] = [];
    for (const turn of read.turns) {
      if (turn.length > TURN_MAX_CHARS) stats.long++;
      else kept.push(scrub(turn));
    }
    if (read.turns.length > 0) stats.sessions++;
    stats.typed += read.turns.length;
    stats.kept += kept.length;
    stats.prs += read.prs.size;
    if (s.folder && s.mtime >= monthAgo) {
      const f = (stats.byFolder[s.folder] ??= { turns: 0, prs: 0 });
      f.turns += read.turns.length;
      const prs = folderPrs.get(s.folder) ?? new Set<string>();
      for (const pr of read.prs) prs.add(pr);
      folderPrs.set(s.folder, prs);
      f.prs = prs.size;
    }
    if (kept.length === 0) return null;
    return promptItem(s, ctx.now, s.project || read.project || 'home folder', kept.join(TURN_SEP), {
      turns: read.turns.length,
      prs: read.prs.size
    });
  });
  ctx.log(
    `turns: ${fmt(stats.kept)} kept of ${fmt(stats.typed)} typed in ${fmt(stats.sessions)} sessions; ${fmt(stats.long)} long, ${fmt(stats.prs)} pull requests`
  );
  return { items: items.filter((i): i is RawItem => i !== null), stats };
}
