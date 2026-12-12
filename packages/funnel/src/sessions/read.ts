// Whole AI sessions, only with "Learn from my AI sessions" on
// (docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md). From each Claude
// Code or Codex session: every line the user typed, the AI's prose just before it, and the moments
// the session file itself records (the options the user picked in a question, a tool call they
// sent back, a reply they stopped). Never tool output, a pasted block, a subagent's session, the
// AI's hidden reasoning, or text a harness injected (reminders, instruction files, memory, notices,
// other agents' reports). A session a program started is not read at all. Read only: nothing here
// stores or sends, and the caller guards every line before keeping it.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { cleanPrompt, notTyped } from '../scanners/prompts.ts';
import { looksSecret } from '../util/secrets.ts';

/** The most of a typed line handed on. What is kept is cut again, shorter, by the caller. */
export const SAID_CHARS = 1_000;
/** The tail of the AI's prose before a moment, so "go with B" has its B. Read, never kept. */
export const BEFORE_CHARS = 400;
/** A typed line longer than this many lines, once code is taken out, is taken to be pasted. */
export const PASTED_LINES = 25;

interface Base {
  /** When the moment happened, as the session file says (ISO). */
  at: string;
  /** The end of the AI's prose before it; empty when there was none. */
  before: string;
}
export type SessionMoment =
  | (Base & { kind: 'said'; text: string })
  | (Base & {
      kind: 'chose';
      question: string;
      options: string[];
      /** The option the AI marked as its recommendation, when it marked one. */
      recommended?: string;
      picked: string[];
      /** What the user added in their own words beside the choice. */
      note?: string;
    })
  | (Base & { kind: 'stopped' })
  | (Base & { kind: 'declined'; tool: string; text?: string });

export interface SessionStats {
  /** Lines the user typed that were kept as moments. */
  typed: number;
  /** Typed lines dropped because they look like they hold a secret. */
  secret: number;
  /** Typed lines dropped as pasted (too many lines once code is out). */
  pasted: number;
  /** User-side lines that were not typed by the user: notices, reminders, reports, wrappers. */
  injected: number;
  /** Lines of the file that did not parse. */
  unparsed: number;
}

export interface SessionRead {
  moments: SessionMoment[];
  /** A program started this session; nothing in it was read. */
  automated: boolean;
  /** The Claude app ran it; the caller keeps it only when the app says nothing else drove it. */
  desktop: boolean;
  /** The byte offset after the last whole line read, to start the next read from. */
  end: number;
  stats: SessionStats;
}

const BLOCK = /<([a-zA-Z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;
const FENCE = /```[\s\S]*?(?:```|$)/g;
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;
const DECLINED = /^The user doesn't want to (?:proceed|take this action)/;
const FEEDBACK = /the user said:\s*([\s\S]*)$/i;
const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** Cuts to `cap` on a word boundary where one is near. */
function cut(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const head = text.slice(0, cap);
  const space = head.lastIndexOf(' ');
  return (space > cap * 0.8 ? head.slice(0, space) : head).trimEnd();
}

/** The last `cap` characters, from a word boundary where one is near. */
export function tail(text: string, cap = BEFORE_CHARS): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= cap) return t;
  const end = t.slice(-cap);
  const space = end.indexOf(' ');
  return (space >= 0 && space < cap * 0.2 ? end.slice(space + 1) : end).trimStart();
}

export type Own = { ok: true; text: string } | { ok: false; why: 'empty' | 'pasted' | 'secret' };

/**
 * What the user wrote themselves in a typed line: tagged blocks (reminders, pasted content,
 * command output) and fenced code taken out, then a long remainder treated as pasted.
 */
export function ownText(raw: string): Own {
  if (looksSecret(raw)) return { ok: false, why: 'secret' };
  const plain = raw.replace(BLOCK, ' ').replace(FENCE, ' ');
  if (plain.split('\n').filter((l) => l.trim()).length > PASTED_LINES)
    return { ok: false, why: 'pasted' };
  const text = cleanPrompt(plain);
  if (notTyped(text)) return { ok: false, why: 'empty' };
  return { ok: true, text: cut(text, SAID_CHARS) };
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The text parts of a message's content, in order. */
function texts(content: unknown, type = 'text'): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.filter((p) => isObj(p) && p.type === type).map((p) => str((p as Json).text));
}

/** A tool result's own text, from a string or text parts. */
function resultText(part: Json): string {
  const c = part.content;
  return typeof c === 'string' ? c : texts(c).join('\n');
}

/**
 * Calls `onLine` with each line from byte `from`; stops when it returns 'stop'. Returns the offset
 * after the last line that parsed, so a line still being written is read whole next time.
 */
export async function eachLine(
  path: string,
  from: number,
  onLine: (line: string) => 'stop' | 'hold' | void
): Promise<number> {
  const stream = createReadStream(path, { encoding: 'utf8', start: from });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let pos = from;
  let end = from;
  try {
    for await (const line of rl) {
      pos += Buffer.byteLength(line, 'utf8') + 1;
      const r = onLine(line);
      if (r === 'stop') break;
      if (r !== 'hold') end = pos;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return end;
}

const empty = (): SessionStats => ({ typed: 0, secret: 0, pasted: 0, injected: 0, unparsed: 0 });

/** The moments of one Claude Code session, from byte `from` (0 for the whole file). */
export async function readClaudeSession(path: string, from = 0): Promise<SessionRead> {
  const moments: SessionMoment[] = [];
  const stats = empty();
  const tools = new Map<string, string>();
  let prose = '';
  let automated = false;
  let desktop = false;

  const typed = (raw: string, at: string) => {
    const own = ownText(raw);
    if (!own.ok) {
      if (own.why === 'secret') stats.secret++;
      else if (own.why === 'pasted') stats.pasted++;
      else stats.injected++;
      return;
    }
    moments.push({ kind: 'said', text: own.text, before: tail(prose), at });
    stats.typed++;
    prose = '';
  };

  const end = await eachLine(path, from, (line) => {
    if (!line.trim()) return;
    let j: Json;
    try {
      j = JSON.parse(line) as Json;
    } catch {
      stats.unparsed++;
      return 'hold';
    }
    const at = str(j.timestamp);
    const msg = isObj(j.message) ? j.message : {};
    if (j.type === 'assistant') {
      if (j.isSidechain) return;
      for (const p of Array.isArray(msg.content) ? msg.content : []) {
        if (!isObj(p)) continue;
        if (p.type === 'text') prose += ' ' + str(p.text);
        else if (p.type === 'tool_use') tools.set(str(p.id), str(p.name));
      }
      return;
    }
    if (j.type !== 'user') return;
    if (typeof j.entrypoint === 'string' && !['cli', 'claude-desktop'].includes(j.entrypoint)) {
      automated = true;
      return 'stop';
    }
    if (j.entrypoint === 'claude-desktop') desktop = true;
    if (j.isSidechain) return;
    const origin = isObj(j.origin) ? j.origin : null;
    const injected =
      j.isMeta === true ||
      j.isCompactSummary === true ||
      j.isVisibleInTranscriptOnly === true ||
      (origin !== null && origin.kind !== 'human') ||
      (typeof j.promptSource === 'string' && !['typed', 'queued'].includes(j.promptSource));
    const content = msg.content;
    const results = Array.isArray(content)
      ? content.filter((p): p is Json => isObj(p) && p.type === 'tool_result')
      : [];

    if (results.length) {
      const answer = isObj(j.toolUseResult) ? j.toolUseResult : null;
      if (answer && Array.isArray(answer.questions) && isObj(answer.answers)) {
        const notes = isObj(answer.annotations) ? answer.annotations : {};
        for (const q of answer.questions.filter(isObj)) {
          const question = str(q.question);
          const picked = str((answer.answers as Json)[question]);
          if (!question || !picked) continue;
          const labels = (Array.isArray(q.options) ? q.options : [])
            .filter(isObj)
            .map((o) => str(o.label));
          const recommended = labels.find((l) => RECOMMENDED.test(l));
          const note = isObj(notes[question]) ? str((notes[question] as Json).notes) : '';
          const own = note ? ownText(note) : null;
          moments.push({
            kind: 'chose',
            question: cut(cleanPrompt(question), SAID_CHARS),
            options: labels.map((l) => l.replace(RECOMMENDED, '')),
            ...(recommended ? { recommended: recommended.replace(RECOMMENDED, '') } : {}),
            picked: (q.multiSelect ? picked.split(', ') : [picked]).map((l) =>
              l.replace(RECOMMENDED, '')
            ),
            ...(own?.ok ? { note: own.text } : {}),
            before: tail(prose),
            at
          });
        }
        prose = '';
        return;
      }
      const decision = isObj(j.permissionDecision) ? j.permissionDecision : null;
      for (const r of results) {
        const text = resultText(r).trim();
        const byUser =
          (r.is_error === true && DECLINED.test(text)) ||
          (decision?.decision === 'reject' && str(decision.source).startsWith('user'));
        if (!byUser) continue;
        const said = FEEDBACK.exec(text)?.[1] ?? '';
        const own = said ? ownText(said) : null;
        moments.push({
          kind: 'declined',
          tool: tools.get(str(r.tool_use_id)) || 'a tool',
          ...(own?.ok ? { text: own.text } : {}),
          before: tail(prose),
          at
        });
        prose = '';
      }
      return;
    }

    const parts = texts(content).map((t) => t.trim());
    if (parts.some((t) => INTERRUPTED.test(t))) {
      moments.push({ kind: 'stopped', before: tail(prose), at });
      prose = '';
      return;
    }
    if (injected) {
      stats.injected++;
      return;
    }
    const raw = parts.join('\n');
    if (raw) typed(raw, at);
  });
  return automated
    ? { moments: [], automated, desktop, end, stats: empty() }
    : { moments, automated, desktop, end, stats };
}

/** The moments of one Codex session, from byte `from`. A session `codex exec` ran is not read. */
export async function readCodexSession(path: string, from = 0): Promise<SessionRead> {
  const moments: SessionMoment[] = [];
  const stats = empty();
  let prose = '';
  let automated = false;
  const end = await eachLine(path, from, (line) => {
    if (!line.trim()) return;
    let j: Json;
    try {
      j = JSON.parse(line) as Json;
    } catch {
      stats.unparsed++;
      return 'hold';
    }
    const p = isObj(j.payload) ? j.payload : {};
    const at = str(j.timestamp);
    if (j.type === 'session_meta') {
      if (p.source === 'exec' || str(p.originator).includes('exec')) {
        automated = true;
        return 'stop';
      }
      return;
    }
    if (j.type === 'event_msg') {
      if (p.type === 'turn_aborted') {
        moments.push({ kind: 'stopped', before: tail(prose), at });
        prose = '';
      } else if (p.type === 'user_message') {
        const own = ownText(str(p.message));
        if (!own.ok) {
          if (own.why === 'secret') stats.secret++;
          else if (own.why === 'pasted') stats.pasted++;
          else stats.injected++;
          return;
        }
        moments.push({ kind: 'said', text: own.text, before: tail(prose), at });
        stats.typed++;
        prose = '';
      }
      return;
    }
    // The AI's prose from its message, not the event that repeats it, so it is counted once.
    if (j.type === 'response_item' && p.type === 'message' && p.role === 'assistant')
      prose += ' ' + texts(p.content, 'output_text').join(' ');
  });
  return automated
    ? { moments: [], automated, desktop: false, end, stats: empty() }
    : { moments, automated, desktop: false, end, stats };
}
