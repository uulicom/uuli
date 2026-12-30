// The journal of every file a chat changed, with the file as it was, so Undo puts it back. Each
// step's intent line is written before the change; the file as it was and as Uuli left it are
// kept by their hash in Uuli's data (mode 0600), never in memory and never read by a chat. Lines
// hold paths, sizes and hashes, never words. docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { gzipSync, gunzipSync } from 'node:zlib';
import { opendir, lstat } from 'node:fs/promises';
import { record } from '../diagnostics.ts';
import type { ChangeSet } from './changes.ts';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { uuliHome } from '@uuli/memory';

/** How long the file as it was is kept after a change. */
export const KEEP_DAYS = 30;

export type StepKind =
  | 'edit'
  | 'write'
  | 'create'
  | 'delete'
  | 'move'
  | 'command'
  | 'commit'
  | 'worktree'
  | 'worktreeTrash'
  | 'worktreeDelete';

/** One change Uuli made, as the journal holds it. */
export interface Step {
  id: string;
  /** The change set (one turn's changes) it belongs to. */
  set: string;
  chat: string;
  at: string;
  kind: StepKind;
  /** The file, or for a command the folder it ran in, as a real path. */
  path: string;
  /** A move's new place. */
  to?: string;
  /** The folders a move made for its new place, outermost first: Undo takes them away if empty. */
  dirs?: string[];
  /** The hash of the file as it was; null when there was none. */
  before: string | null;
  /**
   * The hash Uuli left; null when it left none (a delete). A move keeps its file's size and time
   * instead (`statPrint`), so it never reads the file.
   */
  after: string | null;
  /** The file's mode before, so Undo keeps an executable bit. */
  mode?: number;
  bytes: number;
  /** A command's snapshot (`snapshot.ts`) and the files it changed, relative to the folder. */
  snapshot?: string;
  changed?: string[];
  checkout?: { branch: string; identity: { folder: string; common: string } };
  /** A commit's hash, branch and the commit before it. */
  commit?: { sha: string; branch: string; parent: string };
}

type Line =
  | ({ type: 'step' } & Step)
  | {
      type: 'done';
      id: string;
      ok: boolean;
      after?: string | null;
      changed?: string[];
      commit?: Step['commit'];
      checkout?: Step['checkout'];
    }
  | { type: 'published'; id: string }
  | { type: 'undo'; id: string; at: string; ok: boolean };

/** What the journal knows of a step now. */
export interface StepState extends Step {
  done: boolean;
  ok: boolean;
  undone: boolean;
  published?: boolean;
}

export const changesDir = (): string => join(uuliHome(), 'changes');
export const journalFile = (): string => join(changesDir(), 'journal.jsonl');
const imagesDir = () => join(changesDir(), 'images');

export const hashOf = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex');

export const newId = (prefix: string): string =>
  `${prefix}${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;

function write(line: Line): void {
  mkdirSync(changesDir(), { recursive: true, mode: 0o700 });
  appendFileSync(journalFile(), JSON.stringify(line) + '\n', { mode: 0o600 });
}

/** Every step, folded with its done and undo lines, oldest first. */
export function steps(): StepState[] {
  const file = journalFile();
  if (!existsSync(file)) return [];
  const byId = new Map<string, StepState>();
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    if (!raw.trim()) continue;
    let l: Line;
    try {
      l = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    if (l.type === 'step') {
      const { type: _, ...s } = l;
      byId.set(l.id, { ...s, done: false, ok: false, undone: false });
    } else if (l.type === 'done') {
      const s = byId.get(l.id);
      if (!s) continue;
      s.done = true;
      s.ok = l.ok;
      if (l.after !== undefined) s.after = l.after;
      if (l.changed) s.changed = l.changed;
      if (l.commit) s.commit = l.commit;
      if (l.checkout) s.checkout = l.checkout;
    } else if (l.type === 'published') {
      const s = byId.get(l.id);
      if (s) s.published = true;
    } else if (l.type === 'undo') {
      const s = byId.get(l.id);
      if (s && l.ok) s.undone = true;
    }
  }
  return [...byId.values()];
}

/** Keeps `bytes` by its hash, readable by this user only. */
export function keepImage(bytes: Buffer): string {
  const h = hashOf(bytes);
  const p = join(imagesDir(), h);
  if (!existsSync(p) && !existsSync(p + '.gz')) {
    mkdirSync(imagesDir(), { recursive: true, mode: 0o700 });
    // Keep large binary files off the synchronous compression path.
    const packed =
      bytes.length >= 1024 && bytes.length <= 4 * 1024 * 1024
        ? gzipSync(bytes, { level: 1 })
        : null;
    if (packed && packed.length < bytes.length * 0.9) writeWhole(p + '.gz', packed, 0o600);
    else writeWhole(p, bytes, 0o600);
  }
  return h;
}

/** A kept file's bytes, or null when it is gone. */
export function image(hash: string): Buffer | null {
  try {
    if (!/^[a-f0-9]{64}$/.test(hash)) return null;
    const p = join(imagesDir(), hash);
    return existsSync(p) ? readFileSync(p) : gunzipSync(readFileSync(p + '.gz'));
  } catch {
    return null;
  }
}

/** The hash of the file at `path` now, or null when there is none. */
export function hashNow(path: string): string | null {
  try {
    const info = lstatSync(path);
    if (!info.isFile()) return 'not-a-file';
    return hashOf(readFileSync(path));
  } catch {
    return null;
  }
}

/**
 * Writes `bytes` at `path` whole: into a hidden file beside it, then renamed in, so a reader never
 * sees half a file. The old file's mode is kept.
 */
export function writeWhole(path: string, bytes: Buffer, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.uuli-${randomBytes(4).toString('hex')}`);
  writeFileSync(tmp, bytes, { mode: mode ?? 0o644 });
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

/** What one change did, for the tool's answer and the card. */
export type Applied =
  | { ok: true; step: Step }
  | { ok: false; why: 'changed' | 'exists' | 'missing' | 'failed'; message: string };

export const APPLY_WORDS = {
  changed: 'The file changed since Uuli read it, so Uuli left it as it is.',
  exists: 'A file is already there, so Uuli left it.',
  missing: 'There is no file there any more.',
  failed: 'Uuli could not write that file.'
} as const;

const refuse = (why: keyof typeof APPLY_WORDS): Applied => ({
  ok: false,
  why,
  message: APPLY_WORDS[why]
});

/**
 * Writes, creates or deletes one file, journaled: the intent line first, the file as it was kept
 * by its hash, then the change, then the done line. `expect` is the hash the change was made
 * against (null: no file was there); a file that differs now is left alone.
 */
export function applyFile(opts: {
  set: string;
  chat: string;
  kind: 'edit' | 'write' | 'create' | 'delete';
  path: string;
  /** The new text or bytes; null deletes. */
  text: string | Buffer | null;
  expect: string | null | undefined;
}): Applied {
  const now = hashNow(opts.path);
  if (now === 'not-a-file') return refuse('failed');
  if (opts.expect !== undefined && now !== opts.expect)
    return refuse(opts.expect === null ? 'exists' : now === null ? 'missing' : 'changed');
  if (opts.kind === 'create' && now !== null) return refuse('exists');
  if (opts.kind === 'delete' && now === null) return refuse('missing');
  let before: string | null = null;
  let mode: number | undefined;
  if (now !== null) {
    before = keepImage(readFileSync(opts.path));
    mode = statSync(opts.path).mode & 0o7777;
  }
  const bytes =
    opts.text === null
      ? null
      : Buffer.isBuffer(opts.text)
        ? opts.text
        : Buffer.from(opts.text, 'utf8');
  const step: Step = {
    id: newId('s'),
    set: opts.set,
    chat: opts.chat,
    at: new Date().toISOString(),
    kind: opts.kind,
    path: opts.path,
    before,
    after: bytes ? hashOf(bytes) : null,
    ...(mode !== undefined ? { mode } : {}),
    bytes: bytes?.length ?? 0
  };
  write({ type: 'step', ...step });
  try {
    if (bytes) {
      keepImage(bytes);
      writeWhole(opts.path, bytes, mode);
    } else unlinkSync(opts.path);
  } catch (e) {
    console.error('uuli: a chat could not change a file', e);
    write({ type: 'done', id: step.id, ok: false, after: hashNow(opts.path) });
    return refuse('failed');
  }
  write({ type: 'done', id: step.id, ok: true });
  return { ok: true, step };
}

/**
 * A file's size and modified time, "stat:<bytes>:<ms>", or null when there is no file: how a move
 * tells the file is still as it left it without reading it. A rename keeps both.
 */
export function statPrint(path: string): string | null {
  try {
    const info = lstatSync(path);
    if (!info.isFile()) return null;
    return `stat:${info.size}:${Math.trunc(info.mtimeMs)}`;
  } catch {
    return null;
  }
}

/** Whether the file at `path` is still the one `after` names: by size and time, or by hash. */
const stillAfter = (path: string, after: string | null): boolean =>
  after?.startsWith('stat:') ? statPrint(path) === after : hashNow(path) === after;

/**
 * Renames a file, and across disks copies it with its times and takes the old one away, so its
 * size and time stay as they were.
 */
function renameOrCopy(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    const info = statSync(from);
    copyFileSync(from, to);
    utimesSync(to, info.atime, info.mtime);
    unlinkSync(from);
  }
}

/** The folders above `path` that are not there yet, outermost first. */
function missingDirs(path: string): string[] {
  const out: string[] = [];
  for (let d = dirname(path); !existsSync(d) && d !== dirname(d); d = dirname(d)) out.unshift(d);
  return out;
}

/**
 * Moves one file to a new place, journaled: within a write folder or from one to another, any
 * kind and size. A rename on disk: the file is never read, written or deleted. The folders its new
 * place needs are made and recorded. Never over a file.
 */
export function applyMove(opts: { set: string; chat: string; from: string; to: string }): Applied {
  const now = statPrint(opts.from);
  if (now === null) return refuse(existsSync(opts.from) ? 'failed' : 'missing');
  if (existsSync(opts.to)) return refuse('exists');
  const dirs = missingDirs(opts.to);
  const step: Step = {
    id: newId('s'),
    set: opts.set,
    chat: opts.chat,
    at: new Date().toISOString(),
    kind: 'move',
    path: opts.from,
    to: opts.to,
    ...(dirs.length ? { dirs } : {}),
    before: null,
    after: now,
    bytes: statSync(opts.from).size
  };
  write({ type: 'step', ...step });
  try {
    mkdirSync(dirname(opts.to), { recursive: true });
    renameOrCopy(opts.from, opts.to);
  } catch (e) {
    console.error('uuli: a chat could not move a file', e);
    write({ type: 'done', id: step.id, ok: false });
    return refuse('failed');
  }
  write({ type: 'done', id: step.id, ok: true });
  return { ok: true, step };
}

/** Records a command or a commit: its intent before it runs, its end after. */
export function recordStart(step: Omit<Step, 'id' | 'at'>): Step {
  const s: Step = { ...step, id: newId('s'), at: new Date().toISOString() };
  write({ type: 'step', ...s });
  return s;
}

export function recordDone(
  id: string,
  ok: boolean,
  more: { changed?: string[]; commit?: Step['commit']; checkout?: Step['checkout'] } = {}
): void {
  write({ type: 'done', id, ok, ...more });
}

export function recordPublished(id: string) {
  write({ type: 'published', id });
}
export function recordUndo(id: string, ok: boolean): void {
  write({ type: 'undo', id, at: new Date().toISOString(), ok });
}

/** How an Undo of one file went. */
export type Undone = { ok: true } | { ok: false; message: string };

export const UNDO_WORDS = {
  changed: 'You changed this file since, so Uuli left it as it is.',
  gone: 'The file as it was is no longer kept, so Uuli cannot put it back.',
  taken: 'A file is at its old place again, so Uuli left both as they are.',
  failed: 'Uuli could not put this file back.'
} as const;

/** Puts one file step back while the file is still as Uuli left it. */
export function undoFile(s: StepState): Undone {
  if (s.kind === 'move') {
    if (!s.to || !stillAfter(s.to, s.after)) return { ok: false, message: UNDO_WORDS.changed };
    if (existsSync(s.path)) return { ok: false, message: UNDO_WORDS.taken };
    try {
      mkdirSync(dirname(s.path), { recursive: true });
      renameOrCopy(s.to, s.path);
    } catch (e) {
      console.error('uuli: could not move a file back', e);
      return { ok: false, message: UNDO_WORDS.failed };
    }
    // A folder the move made goes again, only while it is empty.
    for (const d of [...(s.dirs ?? [])].reverse()) {
      try {
        rmdirSync(d);
      } catch {
        break;
      }
    }
    recordUndo(s.id, true);
    return { ok: true };
  }
  if (hashNow(s.path) !== s.after) return { ok: false, message: UNDO_WORDS.changed };
  try {
    if (s.before === null) {
      // A file Uuli made: its bytes stay kept by hash, so taking it away loses nothing.
      if (s.after) keepImage(readFileSync(s.path));
      unlinkSync(s.path);
    } else {
      const was = image(s.before);
      if (!was) return { ok: false, message: UNDO_WORDS.gone };
      writeWhole(s.path, was, s.mode);
    }
  } catch (e) {
    console.error('uuli: could not undo a change', e);
    return { ok: false, message: UNDO_WORDS.failed };
  }
  recordUndo(s.id, true);
  return { ok: true };
}

/** Logical sizes. APFS clones can share blocks with the working tree. */
export async function changeBytes(): Promise<number | null> {
  async function size(dir: string): Promise<number> {
    let bytes = 0;
    for await (const entry of await opendir(dir)) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) bytes += await size(path);
      else if (entry.isFile()) bytes += (await lstat(path)).size;
    }
    return bytes;
  }
  try {
    const bytes = existsSync(changesDir()) ? await size(changesDir()) : 0;
    record('chat.changeHistory', { action: 'measure', outcome: 'done' });
    return bytes;
  } catch {
    record('chat.changeHistory', { action: 'measure', outcome: 'failed' }, 'warn');
    return null;
  }
}

// A proposal and its review text can exist before any journal step does.
function protectCards(keep: Set<string>, cut: number) {
  const dir = join(changesDir(), 'sets');
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const set = JSON.parse(readFileSync(join(dir, name), 'utf8')) as ChangeSet;
    for (const i of set.items) {
      if (Date.parse(set.at) < cut && i.state !== 'waiting') continue;
      for (const h of [i.base, i.last, i.blob, i.doc?.source]) if (h) keep.add(h);
    }
  }
}

let pruning = false;
/** Expire completed steps only after any required Trash moves succeed. */
export async function prune(
  trash: (paths: string[]) => Promise<unknown>,
  now = Date.now()
): Promise<void> {
  if (pruning) return;
  pruning = true;
  try {
    const cut = now - KEEP_DAYS * 86_400_000;
    const old = steps().filter((s) => s.done && Date.parse(s.at) < cut);
    const expired = new Set(old.map((s) => s.id));
    const toTrash: string[] = [];
    const snaps = join(changesDir(), 'snapshots');
    for (const s of old) {
      if (s.kind === 'delete' && s.ok && s.before && !s.undone) {
        const was = image(s.before);
        const p0 = join(imagesDir(), s.before);
        if (!was && (existsSync(p0) || existsSync(p0 + '.gz')))
          throw new Error('Unreadable backup');
        if (was) {
          if (!/^s[a-z0-9]+$/.test(s.id)) return;
          const p = join(changesDir(), 'to-trash', s.id, basename(s.path));
          mkdirSync(dirname(p), { recursive: true });
          writeWhole(p, was, 0o600);
          toTrash.push(p);
        }
      }
      if (s.snapshot && /^k[a-z0-9]+$/.test(s.snapshot)) {
        const aside = join(snaps, s.snapshot + '-aside');
        if (existsSync(aside)) toTrash.push(aside);
      }
    }
    if (toTrash.length) {
      const result = await trash(toTrash);
      if (
        !Array.isArray(result) ||
        result.length !== toTrash.length ||
        !result.every((x) => typeof x === 'string')
      ) {
        record('chat.changeHistory', { action: 'prune', outcome: 'deferred' }, 'warn');
        return;
      }
    }
    // Trash can yield to another writer. Re-read before the synchronous sweep and atomic swap.
    const raw = existsSync(journalFile()) ? readFileSync(journalFile(), 'utf8') : '';
    const lines = raw
      .split('\n')
      .filter(Boolean)
      .filter((rawLine) => {
        const line = JSON.parse(rawLine) as Line;
        return !expired.has(line.id);
      });
    const keep = new Set<string>();
    for (const s of steps()) {
      if (expired.has(s.id)) continue;
      for (const h of [s.before, s.after]) if (h) keep.add(h);
    }
    protectCards(keep, cut);
    if (existsSync(imagesDir()))
      for (const name of readdirSync(imagesDir())) {
        const hash = name.match(/^([a-f0-9]{64})(?:\.gz)?$/)?.[1];
        if (!hash || keep.has(hash)) continue;
        const p = join(imagesDir(), name);
        if (lstatSync(p).mtimeMs < cut) rmSync(p, { force: true });
      }
    for (const s of old) {
      if (!s.snapshot || !/^k[a-z0-9]+$/.test(s.snapshot)) continue;
      rmSync(join(snaps, s.snapshot), { recursive: true, force: true });
      rmSync(join(snaps, s.snapshot + '.json'), { force: true });
    }
    if (expired.size)
      writeWhole(journalFile(), Buffer.from(lines.length ? lines.join('\n') + '\n' : ''), 0o600);
    record('chat.changeHistory', { action: 'prune', outcome: 'done' });
  } catch {
    record('chat.changeHistory', { action: 'prune', outcome: 'failed' }, 'warn');
  } finally {
    pruning = false;
  }
}
