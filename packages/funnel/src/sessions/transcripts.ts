// Whole AI sessions, for a chat that asks to open one: what was typed, the AI's replies, its tool
// calls and their output (docs/decisions/2026-12-23_a-chat-can-open-your-ai-sessions.md). No scan
// uses this. Sessions are found by walking each app's profile folders, never by a path the AI gives.
// A profile folder may itself be a link (a dotfiles folder); a link inside one is never followed.
// Files are streamed: one can hold gigabytes.
import { constants } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';
import { projectWords } from '../scanners/agents.ts';
import { mapLimit } from '../util/exec.ts';
import { list } from '../util/fs.ts';
import { AI_FOLDERS } from '../util/never-read.ts';

export const SESSION_APPS = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok Build',
  cursor: 'Cursor',
  agy: 'Antigravity'
} as const;
export type SessionApp = keyof typeof SESSION_APPS;

export interface Transcript {
  app: SessionApp;
  id: string;
  path: string;
  mtime: number;
  size: number;
  /** The project's readable name, when the folder it sits in gives one. */
  project: string;
  /** The session that started this one, for a subagent's. */
  parent?: string;
}

/** Who a part of a session came from, as the file records it. Typed text can hold a paste. */
export type Speaker = 'user' | 'ai' | 'call' | 'output' | 'app';
export interface Entry {
  who: Speaker;
  text: string;
  /** A tool's name, on a call. */
  tool?: string;
  /** ISO, when the file says. */
  at?: string;
  /** Where its record starts, in bytes of the uncompressed file. */
  start: number;
  /** Characters of its record's text before this part, so a long record is read in pieces. */
  skip: number;
}

/** A record longer than this is named by its size, never held in memory. */
export const RECORD_BYTES = 32 * 1024 * 1024;
/** How much of the end is read first when paging backwards; grown until the page is full. */
const TAIL_BYTES = 1024 * 1024;
/** Over `RECORD_BYTES`, so the last record is whole in it unless it is too large to open. */
const TAIL_MAX = 64 * 1024 * 1024;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const ID = /^[A-Za-z0-9][\w-]{3,127}$/;
const UUID_END = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const SESSION_FILE = /\.jsonl(?:\.zst)?$/;

/** An app's own folder: the default one, or a profile kept beside it or anywhere else. */
export interface SessionProfile {
  app: SessionApp;
  dir: string;
}

/** Each app's profile folders in a home, by name: `~/.claude`, `~/.claude-work` and the like. */
const PROFILE_NAMES: [SessionApp, RegExp][] = [
  ['claude', /^\.claude(?:$|[-_.])/],
  ['codex', /^\.codex(?:$|[-_.])/],
  ['grok', /^\.grok(?:$|[-_.])/],
  ['cursor', /^\.cursor(?:$|[-_.])/],
  ['agy', /^\.gemini(?:$|[-_.])/]
];

/**
 * Every readable session, newest first: in the home's profile folders and in `profiles`, folders
 * kept elsewhere. With `links`, a profile folder that is itself a link is followed.
 */
export async function listTranscripts(
  home: string,
  opts: {
    signal?: AbortSignal;
    profiles?: SessionProfile[];
    links?: boolean;
    /** Home needs active top-level sessions, retaining duplicate IDs to reject ambiguous choices. */
    continuations?: boolean;
  } = {}
): Promise<Transcript[]> {
  const { signal } = opts;
  const root = await realpath(home).catch(() => null);
  if (!root) return [];
  const found: Omit<Transcript, 'mtime' | 'size'>[] = [];
  const inside = async (dir: string) => {
    if (signal?.aborted) return { dirs: [], files: [] };
    const r = await list(dir);
    const entries = r.ok ? r.entries.filter((e) => !AI_FOLDERS.has(e.name.toLowerCase())) : [];
    return {
      dirs: entries.filter((e) => e.isDirectory()).map((e) => e.name),
      files: entries.filter((e) => e.isFile()).map((e) => e.name)
    };
  };
  const add = (app: SessionApp, id: string, path: string, project = '', parent?: string) => {
    if (ID.test(id)) found.push({ app, id, path, project, ...(parent ? { parent } : {}) });
  };
  const stem = (name: string) => name.replace(SESSION_FILE, '');

  /** Subagent runs sit at any depth under `subagents`. */
  const subagents = async (dir: string, parent: string, project: string, depth = 0) => {
    const at = await inside(dir);
    for (const f of at.files)
      if (SESSION_FILE.test(f) && f.startsWith('agent-'))
        add('claude', stem(f), join(dir, f), project, parent);
    if (depth < 3)
      for (const d of at.dirs) await subagents(join(dir, d), parent, project, depth + 1);
  };
  const claude = async (profile: string) => {
    const projects = join(profile, 'projects');
    await mapLimit((await inside(projects)).dirs, 8, async (p) => {
      const dir = join(projects, p);
      const project =
        projectWords(p.replace(/--claude-worktrees-.*$/, ''), root)[0] ?? 'home folder';
      const at = await inside(dir);
      for (const f of at.files)
        if (SESSION_FILE.test(f)) add('claude', stem(f), join(dir, f), project);
      if (!opts.continuations)
        for (const id of at.dirs) await subagents(join(dir, id, 'subagents'), id, project);
    });
  };
  const codex = async (dir: string, depth = 0): Promise<void> => {
    const at = await inside(dir);
    for (const f of at.files) {
      const id = SESSION_FILE.test(f) ? UUID_END.exec(stem(f))?.[1] : undefined;
      if (id) add('codex', id, join(dir, f));
    }
    if (depth < 4) for (const d of at.dirs) await codex(join(dir, d), depth + 1);
  };
  const grok = async (profile: string) => {
    const sessions = join(profile, 'sessions');
    for (const folder of (await inside(sessions)).dirs) {
      let project = '';
      try {
        project = basename(decodeURIComponent(folder));
      } catch {
        // A name that does not decode gives no project.
      }
      for (const id of (await inside(join(sessions, folder))).dirs)
        if ((await inside(join(sessions, folder, id))).files.includes('updates.jsonl'))
          add('grok', id, join(sessions, folder, id, 'updates.jsonl'), project);
    }
  };
  const cursor = async (profile: string) => {
    const projects = join(profile, 'projects');
    for (const p of (await inside(projects)).dirs) {
      const dir = join(projects, p, 'agent-transcripts');
      const at = await inside(dir);
      const project = projectWords(p, root)[0] ?? '';
      for (const f of at.files)
        if (SESSION_FILE.test(f)) add('cursor', stem(f), join(dir, f), project);
      for (const id of at.dirs)
        if ((await inside(join(dir, id))).files.includes(id + '.jsonl'))
          add('cursor', id, join(dir, id, id + '.jsonl'), project);
    }
  };
  const agy = async (profile: string) => {
    // `profile` is `~/.gemini`, which holds one folder per profile, or one of those folders.
    const own = (await inside(profile)).dirs.filter((d) => /^antigravity(?:$|[-_.])/.test(d));
    for (const dir of [profile, ...own.map((d) => join(profile, d))]) {
      const brain = join(dir, 'brain');
      for (const id of (await inside(brain)).dirs) {
        const logs = join(brain, id, '.system_generated', 'logs');
        const files = (await inside(logs)).files;
        const file = ['transcript_full.jsonl', 'transcript.jsonl'].find((f) => files.includes(f));
        if (file) add('agy', id, join(logs, file));
      }
    }
  };

  const walk: Record<SessionApp, (profile: string) => Promise<unknown>> = {
    claude,
    codex: (p) =>
      opts.continuations
        ? codex(join(p, 'sessions'))
        : Promise.all(['sessions', 'archived_sessions'].map((d) => codex(join(p, d)))),
    grok,
    cursor,
    agy
  };
  const top = await list(root);
  const named = (top.ok ? top.entries : []).flatMap((e): SessionProfile[] => {
    if (!e.isDirectory() && !(opts.links && e.isSymbolicLink())) return [];
    return PROFILE_NAMES.filter(([, name]) => name.test(e.name)).map(([app]) => ({
      app,
      dir: join(root, e.name)
    }));
  });
  // Each by its real folder, once, however many names lead to it.
  const profiles = new Map<string, SessionProfile>();
  for (const p of [...named, ...(opts.profiles ?? [])]) {
    const dir = isAbsolute(p.dir) ? await realpath(p.dir).catch(() => null) : null;
    if (dir) profiles.set(`${p.app}:${dir}`, { app: p.app, dir });
  }
  await Promise.all([...profiles.values()].map((p) => walk[p.app](p.dir)));
  const sized = await mapLimit(found, 32, async (f): Promise<Transcript | null> => {
    const info = await lstat(f.path).catch(() => null);
    return info?.isFile() ? { ...f, mtime: info.mtimeMs, size: info.size } : null;
  });
  // The same session can stand twice, plain beside compressed or copied to the archive.
  const byId = new Map<string, Transcript>();
  for (const t of sized) {
    if (!t) continue;
    const key = opts.continuations ? t.path : [t.app, t.parent ?? '', t.id].join(':');
    if ((byId.get(key)?.mtime ?? -1) < t.mtime) byId.set(key, t);
  }
  return [...byId.values()].sort((a, b) => b.mtime - a.mtime || (a.id < b.id ? -1 : 1));
}

/** Opens a listed session, refusing a link anywhere on its path. */
async function openFile(t: Transcript): Promise<FileHandle> {
  const file = await open(t.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    // Checked after opening, against what was opened, so a folder swapped for a link is caught.
    const [real, opened, named] = await Promise.all([realpath(t.path), file.stat(), lstat(t.path)]);
    if (real === t.path && opened.isFile() && opened.ino === named.ino && opened.dev === named.dev)
      return file;
  } catch (e) {
    await file.close();
    throw e;
  }
  await file.close();
  throw new Error('session moved');
}

const compressed = (t: Transcript) => t.path.endsWith('.zst');

/** The file's uncompressed bytes from `start`. A compressed file is read from its beginning. */
async function* bytesFrom(
  t: Transcript,
  start: number,
  signal?: AbortSignal
): AsyncGenerator<Buffer> {
  const file = await openFile(t);
  const raw = file.createReadStream({
    start: compressed(t) ? 0 : start,
    highWaterMark: 1024 * 1024
  });
  let stream: Readable = raw;
  if (compressed(t)) {
    const plain = createZstdDecompress();
    raw.on('error', (e) => plain.destroy(e));
    stream = raw.pipe(plain);
  }
  let skip = compressed(t) ? start : 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      signal?.throwIfAborted();
      if (skip >= chunk.length) {
        skip -= chunk.length;
        continue;
      }
      yield skip ? chunk.subarray(skip) : chunk;
      skip = 0;
    }
  } finally {
    stream.destroy();
    raw.destroy();
    await file.close().catch(() => {});
  }
}

interface Rec {
  start: number;
  end: number;
  /** Null when the record is over `RECORD_BYTES`. */
  bytes: Buffer | null;
  /** False for a last line with no line end: the app may still be writing it. */
  whole: boolean;
}

/** The file's records from `start`, which must be where a line begins. */
async function* recordsFrom(
  t: Transcript,
  start: number,
  signal?: AbortSignal
): AsyncGenerator<Rec> {
  let held: Buffer[] = [];
  let size = 0;
  let at = start;
  const take = (whole: boolean): Rec => {
    const rec = {
      start: at,
      end: at + size + (whole ? 1 : 0),
      bytes: size > RECORD_BYTES ? null : Buffer.concat(held),
      whole
    };
    held = [];
    size = 0;
    at = rec.end;
    return rec;
  };
  const hold = (part: Buffer) => {
    size += part.length;
    if (size > RECORD_BYTES) held = [];
    else if (part.length) held.push(part);
  };
  for await (const chunk of bytesFrom(t, start, signal)) {
    let from = 0;
    for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, from)) {
      hold(chunk.subarray(from, i));
      yield take(true);
      from = i + 1;
    }
    hold(chunk.subarray(from));
  }
  if (size) yield take(false);
}

const sizeWords = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;

/**
 * Embedded pictures say their size instead, and so does any other encoded run far longer than a
 * key. A match starts only where a run does, so a long text is read through once.
 */
const plain = (s: string) =>
  s.replace(
    /data:[\w/+.-]{1,100};base64,[A-Za-z0-9+/_-]{2000,}={0,2}|(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{20000,}={0,2}/g,
    (d) => `[${sizeWords(d.length)} of encoded data]`
  );

function shownInput(v: unknown): string {
  if (typeof v === 'string') {
    // Codex keeps a call's fields as JSON in a string.
    if (/^\s*\{/.test(v))
      try {
        return shownInput(JSON.parse(v));
      } catch {
        // Not JSON: shown as written.
      }
    return plain(v);
  }
  if (v === undefined || v === null) return '';
  if (isObj(v)) {
    const fields = Object.entries(v).filter(([, x]) => x !== undefined && x !== null);
    return fields
      .map(([k, x]) => `${k}: ${typeof x === 'string' ? plain(x) : plain(JSON.stringify(x))}`)
      .join('\n');
  }
  return plain(JSON.stringify(v));
}

/** Text from a string, a list of parts, or one part. */
function shownText(v: unknown): string {
  if (typeof v === 'string') return plain(v);
  if (Array.isArray(v)) return v.map(shownText).filter(Boolean).join('\n');
  if (!isObj(v)) return '';
  if (/image/.test(str(v.type))) return '[an image]';
  if (typeof v.text === 'string') return plain(v.text);
  if (v.content !== undefined) return shownText(v.content);
  return '';
}

type Part = Pick<Entry, 'who' | 'text' | 'tool'>;
/** Text the app added on the user's side: reminders, instruction files, command wrappers. */
const added = (text: string) => /^\s*(?:<[a-zA-Z][\w-]*[\s>]|# AGENTS\.md|Caveat:)/.test(text);

function messageParts(role: unknown, content: unknown, byApp: boolean): Part[] {
  const parts = Array.isArray(content) ? content : [content];
  return parts.flatMap((p): Part[] => {
    if (isObj(p) && (p.type === 'tool_use' || p.type === 'server_tool_use'))
      return [{ who: 'call', tool: str(p.name), text: shownInput(p.input) }];
    if (isObj(p) && /tool_result$/.test(str(p.type)))
      return [{ who: 'output', text: shownText(p.content) }];
    const text = shownText(p);
    if (role === 'assistant') return [{ who: 'ai', text }];
    return [{ who: byApp || added(text) ? 'app' : 'user', text }];
  });
}

/** What one record holds. Settings, counts, hidden reasoning and system prompts give nothing. */
function partsOf(app: SessionApp, j: Json): Part[] {
  if (app === 'claude' || app === 'cursor') {
    const role = str(j.role) || str(j.type);
    if (role !== 'user' && role !== 'assistant') return [];
    const message = isObj(j.message) ? j.message : j;
    const origin = isObj(j.origin) ? j.origin : null;
    return messageParts(
      role,
      message.content,
      j.isMeta === true || j.isCompactSummary === true || (!!origin && origin.kind !== 'human')
    );
  }
  if (app === 'codex') {
    const p = isObj(j.payload) ? j.payload : {};
    if (j.type === 'compacted') return [{ who: 'app', text: shownText(p.message) }];
    if (j.type !== 'response_item') return [];
    if (p.type === 'message')
      return p.role === 'user' || p.role === 'assistant'
        ? messageParts(p.role, p.content, false)
        : [];
    if (p.type === 'agent_message') return [{ who: 'ai', text: shownText(p.content) }];
    if (/_call$/.test(str(p.type)))
      return [
        {
          who: 'call',
          tool: str(p.name) || str(p.type).replace(/_call$/, ''),
          text: shownInput(p.arguments ?? p.input ?? p.action)
        }
      ];
    if (/_call_output$/.test(str(p.type))) return [{ who: 'output', text: shownText(p.output) }];
    return [];
  }
  if (app === 'grok') {
    const params = isObj(j.params) ? j.params : {};
    const u = isObj(params.update) ? params.update : {};
    if (u.sessionUpdate === 'user_message_chunk') {
      const text = shownText(u.content);
      return [{ who: added(text) ? 'app' : 'user', text }];
    }
    if (u.sessionUpdate === 'agent_message_chunk')
      return [{ who: 'ai', text: shownText(u.content) }];
    if (u.sessionUpdate === 'tool_call')
      return [{ who: 'call', tool: str(u.title), text: shownInput(u.rawInput) }];
    if (u.sessionUpdate === 'tool_call_update') {
      const output = shownText(u.content) || shownInput(u.rawOutput);
      return output ? [{ who: 'output', text: output }] : [];
    }
    return [];
  }
  const text = shownText(j.content);
  if (j.type === 'USER_INPUT') return [{ who: 'user', text }];
  if (j.type === 'PLANNER_RESPONSE')
    return [
      { who: 'ai', text },
      ...(Array.isArray(j.tool_calls) ? j.tool_calls : [])
        .filter(isObj)
        .map((c): Part => ({ who: 'call', tool: str(c.name), text: shownInput(c.args) }))
    ];
  if (j.type === 'ERROR_MESSAGE') return [{ who: 'output', text: shownText(j.error) }];
  if (j.type === 'SYSTEM_MESSAGE') return [];
  if (j.type === 'CHECKPOINT') return [{ who: 'app', text }];
  return [{ who: 'output', text }];
}

function timeOf(j: Json): string | undefined {
  const v = j.timestamp ?? j.created_at;
  const ms = typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : Date.parse(str(v));
  return Number.isFinite(ms) && Math.abs(ms) < 8e15 ? new Date(ms).toISOString() : undefined;
}

/** A record's entries; null when it does not parse. */
function entriesOf(app: SessionApp, rec: Rec): Entry[] | null {
  if (!rec.bytes)
    return [
      {
        who: 'app',
        text: `[One record of ${sizeWords(rec.end - rec.start)}, too large to open]`,
        start: rec.start,
        skip: 0
      }
    ];
  const line = rec.bytes.toString('utf8').trim();
  if (!line) return [];
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(j)) return [];
  const at = timeOf(j);
  let skip = 0;
  return partsOf(app, j).flatMap((p): Entry[] => {
    if (!p.text.trim() && p.who !== 'call') return [];
    const e: Entry = {
      who: p.who,
      text: p.text,
      ...(p.tool ? { tool: p.tool } : {}),
      ...(at ? { at } : {}),
      start: rec.start,
      skip
    };
    // One more than the text, so each part of a record has a place of its own, an empty one too.
    skip += p.text.length + 1;
    return [e];
  });
}

/** Grok writes a message in small pieces. Pieces of one message read as one. */
const joins = (app: SessionApp, a: Entry | undefined, b: Entry): boolean =>
  app === 'grok' && a?.who === b.who && (b.who === 'ai' || b.who === 'user');

function merge(app: SessionApp, out: Entry[], e: Entry): void {
  const last = out.at(-1);
  if (last && joins(app, last, e)) last.text += e.text;
  else out.push({ ...e });
}

/** A place in a session: the byte its record starts at, and characters into that record. */
export interface Place {
  byte: number;
  skip: number;
}
export const placeText = (p: Place): string => (p.skip ? `${p.byte}.${p.skip}` : `${p.byte}`);
export function placeOf(text: string): Place | null {
  const m = /^(\d{1,15})(?:\.(\d{1,12}))?$/.exec(text.trim());
  return m ? { byte: Number(m[1]), skip: Number(m[2] ?? 0) } : null;
}

export interface Page {
  entries: Entry[];
  /** Where the next page starts; absent at the end. */
  next?: Place;
  /** The place this page starts, to read the page before it; absent at the beginning. */
  before?: Place;
  /** The place given is not where a record begins. */
  badPlace?: true;
}

export interface PageOptions {
  signal?: AbortSignal;
  /** Which parts to give; all when left out. */
  wanted?: (e: Entry) => boolean;
  /** What naming a part adds to the page, counted with its text. */
  label?: (e: Entry) => number;
}

/** True when a line begins at `byte`. */
async function lineStarts(t: Transcript, byte: number, signal?: AbortSignal): Promise<boolean> {
  if (byte === 0) return true;
  for await (const chunk of bytesFrom(t, byte - 1, signal)) return chunk[0] === 10;
  return false;
}

/** A page forward from `from`, at most `chars` of text. */
export async function readForward(
  t: Transcript,
  from: Place,
  chars: number,
  { signal, wanted = () => true, label = () => 0 }: PageOptions = {}
): Promise<Page> {
  if (!(await lineStarts(t, from.byte, signal))) return { entries: [], badPlace: true };
  const entries: Entry[] = [];
  let used = 0;
  const before = from.byte || from.skip ? { before: from } : {};
  for await (const rec of recordsFrom(t, from.byte, signal)) {
    const got = entriesOf(t.app, rec);
    // The line may still be being written: stop, so it is read whole next time.
    if (!got && !rec.whole) break;
    const skipped = rec.start === from.byte ? from.skip : 0;
    for (const e of got ?? []) {
      if (!wanted(e)) continue;
      const cut = Math.max(0, skipped - e.skip);
      if (cut && cut >= e.text.length) continue; // Given on an earlier page.
      const room = chars - used;
      if (room <= 0) return { entries, ...before, next: { byte: e.start, skip: e.skip + cut } };
      const text = e.text.slice(cut, cut + room);
      const part = { ...e, text, skip: e.skip + cut };
      used += text.length + (joins(t.app, entries.at(-1), part) ? 0 : label(part));
      merge(t.app, entries, part);
      if (cut + text.length < e.text.length)
        return { entries, ...before, next: { byte: e.start, skip: e.skip + cut + text.length } };
    }
  }
  return { entries, ...before };
}

/** The bytes just before `end` (the file's own end when absent), at most `want` of them. */
async function bytesBefore(
  t: Transcript,
  end: number | undefined,
  want: number,
  signal?: AbortSignal
): Promise<{ bytes: Buffer; start: number }> {
  if (!compressed(t)) {
    const file = await openFile(t);
    try {
      const stop = Math.min(end ?? Infinity, (await file.stat()).size);
      const start = Math.max(0, stop - want);
      const bytes = Buffer.alloc(stop - start);
      let filled = 0;
      while (filled < bytes.length) {
        signal?.throwIfAborted();
        const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, start + filled);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      return { bytes: bytes.subarray(0, filled), start };
    } finally {
      await file.close();
    }
  }
  // A compressed file has no way in from the end: keep the last part while it streams.
  let kept: Buffer[] = [];
  let size = 0;
  let at = 0;
  for await (const chunk of bytesFrom(t, 0, signal)) {
    const part = end === undefined ? chunk : chunk.subarray(0, Math.max(0, end - at));
    at += part.length;
    kept.push(part);
    size += part.length;
    while (kept.length && size - kept[0].length >= want) size -= kept.shift()!.length;
    if (part.length < chunk.length) break;
  }
  const all = Buffer.concat(kept);
  kept = [];
  const bytes = all.subarray(Math.max(0, all.length - want));
  return { bytes, start: at - bytes.length };
}

/** Where the line that ends at `end` begins, found without holding it. */
async function lineBefore(t: Transcript, end: number, signal?: AbortSignal): Promise<number> {
  // The line's own end is not the one looked for.
  const stop = end - 1;
  if (compressed(t)) {
    let at = 0;
    let start = 0;
    for await (const chunk of bytesFrom(t, 0, signal)) {
      const nl = chunk.subarray(0, Math.max(0, stop - at)).lastIndexOf(10);
      if (nl !== -1) start = at + nl + 1;
      at += chunk.length;
      if (at >= stop) break;
    }
    return start;
  }
  const file = await openFile(t);
  try {
    const buf = Buffer.alloc(TAIL_BYTES);
    for (let to = stop; to > 0;) {
      signal?.throwIfAborted();
      const from = Math.max(0, to - buf.length);
      const { bytesRead } = await file.read(buf, 0, to - from, from);
      const nl = buf.subarray(0, bytesRead).lastIndexOf(10);
      if (nl !== -1) return from + nl + 1;
      to = from;
    }
    return 0;
  } finally {
    await file.close();
  }
}

/** The page that ends at `to`, or at the end of the session: its last `chars` of text. */
export async function readBackward(
  t: Transcript,
  to: Place | null,
  chars: number,
  { signal, wanted = () => true, label = () => 0 }: PageOptions = {}
): Promise<Page> {
  if (to && !(await lineStarts(t, to.byte, signal))) return { entries: [], badPlace: true };
  // Part of the record at `to` can come before it, when a page stopped inside that record.
  const head: Entry[] = [];
  if (to?.skip)
    for await (const rec of recordsFrom(t, to.byte, signal)) {
      for (const e of entriesOf(t.app, rec) ?? [])
        if (e.skip < to.skip && wanted(e))
          head.push({ ...e, text: e.text.slice(0, to.skip - e.skip) });
      break;
    }
  // A compressed file is unpacked from its beginning each time, so it is read once, at the most.
  for (let want = compressed(t) ? TAIL_MAX : TAIL_BYTES; ; want = Math.min(TAIL_MAX, want * 4)) {
    const { bytes, start } = await bytesBefore(t, to?.byte, want, signal);
    const stop = start + bytes.length;
    // The first line is cut unless the window reaches the beginning.
    const nl = start === 0 ? -1 : bytes.indexOf(10);
    let first = start === 0 ? 0 : nl === -1 ? stop : start + nl + 1;
    const all: Entry[] = [];
    for (let from = first; from < stop;) {
      const at = bytes.indexOf(10, from - start);
      const end = at === -1 ? stop : start + at;
      const rec = {
        start: from,
        end,
        bytes: end - from > RECORD_BYTES ? null : bytes.subarray(from - start, end - start),
        whole: at !== -1
      };
      for (const e of entriesOf(t.app, rec) ?? []) if (wanted(e)) all.push(e);
      from = end + 1;
    }
    if (first >= stop && stop > 0 && want >= TAIL_MAX) {
      // The last record alone is larger than the window: name it, and go on from before it.
      first = await lineBefore(t, stop, signal);
      const rec = { start: first, end: stop, bytes: null, whole: true };
      all.push(...entriesOf(t.app, rec)!.filter(wanted));
    }
    all.push(...head);
    const kept: Entry[] = [];
    let used = 0;
    let i = all.length - 1;
    let cutTop = false;
    for (; i >= 0 && used < chars; i--) {
      const e = all[i];
      const cut = Math.max(0, e.text.length - (chars - used));
      const part = cut ? { ...e, text: e.text.slice(cut), skip: e.skip + cut } : e;
      // A piece that joins the one after it shares its label.
      const after = kept[0];
      used += part.text.length + (after && joins(t.app, part, after) ? 0 : label(part));
      kept.unshift(part);
      cutTop = cut > 0;
    }
    if (used < chars && first > 0 && want < TAIL_MAX) continue;
    const entries: Entry[] = [];
    for (const e of kept) merge(t.app, entries, e);
    // Stopped at a part, or read everything from `first` on.
    const top = kept[0];
    const before =
      top && (cutTop || i >= 0)
        ? { byte: top.start, skip: top.skip }
        : first > 0
          ? { byte: first, skip: 0 }
          : null;
    return { entries, ...(before ? { before } : {}), ...(to ? { next: to } : {}) };
  }
}

export interface SessionHits {
  /** The records with the most of the words, in the order they were said. */
  entries: Entry[];
  /** Every word was found somewhere in the session. */
  all: boolean;
  /** Set when time ran out: where to go on from. */
  next?: Place;
  /** Records too large to open, so not searched. */
  tooLarge: number;
}

/**
 * Whether a raw line may hold one of the words, before it is parsed. JSON can write anything but
 * plain letters and digits another way, so only a word's longest plain piece is looked for.
 */
function mayHold(words: string[]): (raw: string) => boolean {
  const pieces = words.map((w) =>
    (w.match(/[a-z0-9]+/g) ?? []).reduce((a, b) => (b.length > a.length ? b : a), '')
  );
  return (raw) => raw.includes('\\u') || pieces.some((p) => raw.includes(p));
}

/** Finds `words` (lower case) in one session, from `from`, until `until` (ms on the clock). */
export async function findIn(
  t: Transcript,
  words: string[],
  opts: { from?: Place; keep?: number; until?: number; signal?: AbortSignal } = {}
): Promise<SessionHits & { badPlace?: true }> {
  const from = opts.from?.byte ?? 0;
  if (!(await lineStarts(t, from, opts.signal)))
    return { entries: [], all: false, tooLarge: 0, badPlace: true };
  const keep = opts.keep ?? 3;
  const missing = new Set(words);
  const may = mayHold(words);
  let best: { e: Entry; n: number }[] = [];
  let next: Place | undefined;
  let tooLarge = 0;
  const ranked = () => best.sort((a, b) => b.n - a.n || b.e.start - a.e.start).slice(0, keep);
  const look = (e: Entry) => {
    const low = e.text.toLowerCase();
    const has = words.filter((w) => low.includes(w));
    if (!has.length) return;
    for (const w of has) missing.delete(w);
    best.push({ e, n: has.length });
    if (best.length > keep * 8) best = ranked();
  };
  // Grok's pieces of one message are put together before they are looked at.
  let held: Entry | undefined;
  let pieces: string[] = [];
  const flush = () => {
    if (held) look({ ...held, text: pieces.join('') });
    held = undefined;
    pieces = [];
  };
  for await (const rec of recordsFrom(t, from, opts.signal)) {
    if (opts.until && performance.now() > opts.until) {
      next = { byte: rec.start, skip: 0 };
      break;
    }
    if (!rec.bytes) {
      tooLarge++;
      continue;
    }
    if (t.app !== 'grok' && !may(rec.bytes.toString('utf8').toLowerCase())) continue;
    for (const e of entriesOf(t.app, rec) ?? []) {
      if (!joins(t.app, held, e)) flush();
      held ??= e;
      pieces.push(e.text);
      if (t.app !== 'grok') flush();
    }
  }
  flush();
  return {
    entries: ranked()
      .map((b) => b.e)
      .sort((a, b) => a.start - b.start || a.skip - b.skip),
    all: missing.size === 0,
    tooLarge,
    ...(next ? { next } : {})
  };
}

// The folder a session ran in never changes, so it is read once per file, once it is there.
const folders = new Map<string, string>();

/**
 * The folder a session ran in, from its first records, or null when it does not say. Cursor and
 * Antigravity never do.
 */
export async function folderOf(
  t: Transcript,
  signal?: AbortSignal,
  purpose?: 'continue'
): Promise<string | null> {
  // A Home link must re-check the file at every step, including when its path has been reused.
  const known = purpose === 'continue' ? undefined : folders.get(t.path);
  if (known !== undefined) return known;
  let folder: string | null = null;
  if (t.app === 'grok') {
    try {
      folder = decodeURIComponent(t.path.split(sep).at(-3) ?? '') || null;
    } catch {
      folder = null;
    }
  } else if (t.app === 'claude' || t.app === 'codex') {
    let seen = 0;
    try {
      for await (const rec of recordsFrom(t, 0, signal)) {
        let j: unknown = null;
        try {
          j = JSON.parse(rec.bytes?.toString('utf8') ?? '');
        } catch {
          // Not a record: look at the next.
        }
        const from = isObj(j) ? (isObj(j.payload) ? j.payload : j) : {};
        if (purpose === 'continue') {
          // A tool's headless or delegated runs aren't independent projects to pick up.
          if (
            t.app === 'codex' &&
            (from.source === 'exec' ||
              from.originator === 'codex_exec' ||
              (isObj(from.source) && from.source.subagent))
          )
            return null;
          if (
            t.app === 'claude' &&
            (from.isSidechain ||
              (from.entrypoint &&
                from.entrypoint !== 'cli' &&
                from.entrypoint !== 'claude-desktop'))
          )
            return null;
        }
        folder = str(from.cwd) || null;
        if (folder || ++seen >= 50 || rec.end > 4 * 1024 * 1024) break;
      }
    } catch {
      return null;
    }
  }
  if (folders.size > 20_000) folders.clear();
  if (folder) folders.set(t.path, folder);
  return folder;
}
