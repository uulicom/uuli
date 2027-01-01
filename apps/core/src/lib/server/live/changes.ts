import { changeCounts } from '../../end-review.ts';
import { workers } from '../workflows/active.ts';
import { matchesCheckoutIdentity } from './checkout-identity.ts';
// A turn's changes as one change set: in ask mode each change waits, with its new text, until the
// user presses Apply in Uuli's page with a one-time code no tool answer carries; in a work session
// each applies as it is made. Either way every applied change is a journal step with Undo, and the
// card shows each file's diff. docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gitFileName } from './worktree-paths.ts';
import type { AccessChoice } from '@uuli/contract';
import { checkout, gitStatus, isRepo, undoCommit } from './commit.ts';
import { counts, shownDiff, type DiffLine } from './diff.ts';
import {
  applyFile,
  applyMove,
  changesDir,
  KEEP_DAYS,
  hashNow,
  hashOf,
  statPrint,
  image,
  keepImage,
  newId,
  recordUndo,
  steps,
  undoFile,
  type StepState
} from './journal.ts';
import { readHome } from '../homes.ts';
import { refusalOf, shown } from './scope.ts';
import { workerMode } from './worker-grants.ts';
import { sessionOf, setSessionSaving, type Session } from './session.ts';
import { restoreSnapshot } from './snapshot.ts';
import { videoPath } from './video.ts';
import { ANY_MAX_BYTES, checkWrite, secondLook, WRITE_REFUSED, writeRoots } from './write-scope.ts';

/** How long a change waits for Apply before it is dropped. */
export const WAIT_MS = 24 * 60 * 60_000;

export type ItemKind =
  'edit' | 'write' | 'create' | 'delete' | 'move' | 'command' | 'check' | 'commit';

export type ItemState = 'waiting' | 'applied' | 'skipped' | 'undone' | 'discarded' | 'failed';

/** One file's change, one command or one commit in a set. */
export interface Item {
  id: string;
  at?: string;
  allowSessionSaving?: boolean;
  /** Native output grants no Uuli commit permission or Undo step. */
  previewOnly?: true;
  kind: ItemKind;
  /** The file, or a command's folder, as a real path and as the user would write it. */
  path: string;
  shown: string;
  to?: string;
  toShown?: string;
  /** The write root it is in. */
  root: string;
  state: ItemState;
  /** Why it waits for Apply, in Uuli's words. */
  why?: string;
  /** What happened when it was applied or undone, in Uuli's words. */
  note?: string;
  added: number;
  removed: number;
  /** The file's hash when the change was first made; null when there was no file. */
  base?: string | null;
  /** The new text while it waits; null for a delete. Dropped once applied. */
  text?: string | null;
  /** The journal steps that made it, in order. */
  steps?: string[];
  /** The hash Uuli left, for the diff once applied. */
  last?: string | null;
  /** The file held the user's own uncommitted changes before Uuli touched it. */
  dirty?: boolean;
  /** Only paths already dirty before this command. Older records have one dirty flag. */
  overlaps?: string[];
  command?: string;
  code?: number | null;
  seconds?: number;
  timedOut?: boolean;
  changed?: string[];
  /** File versions left by a successful command, separate from the full Undo list. */
  versions?: (string | null)[];
  reviewOnly?: boolean;
  sha?: string;
  /** The file is not text: no line counts and no diff. */
  binary?: true;
  /** The folder (real path) the user has not yet said Yes to: it waits for that, then for Apply. */
  folder?: string;
  /** The hash of the new bytes while a file that is not text waits (kept with the images). */
  blob?: string;
  /** A document Uuli made: its kind, size, pages and the hash of its review text. */
  doc?: {
    generated?: true;
    authored?: true;
    name: string;
    bytes: number;
    pages?: number;
    detail?: string;
    source: string;
  };
}

export interface ChangeSet {
  id: string;
  chat: string;
  /** The answer it belongs to, once the answer is saved. */
  message: string | null;
  at: string;
  mode: 'ask' | 'session';
  /** The work session's folder, in a session. */
  folder?: string;
  sessionId?: string;
  /** Resumes share the task, but another pass in the same chat is independent. */
  workerTask?: string;
  items: Item[];
  /** The exact proposal at which the provider paused for tests. */
  checkAfterApply?: string;
  /** The hash of the page's one-time Apply code, once the page asked for one. */
  code?: string;
}

const dir = () => join(changesDir(), 'sets');
// Keep a running writer and its review card on the same object across a Dev reload.
const cache = ((globalThis as { uuliFileSets?: Map<string, ChangeSet> }).uuliFileSets ??= new Map<
  string,
  ChangeSet
>());

// Wait for the existing one-use Apply or Discard handler. The model has no approval code.
const watchers = ((
  globalThis as { uuliReviewWatchers?: WeakMap<ChangeSet, Set<() => void>> }
).uuliReviewWatchers ??= new WeakMap<ChangeSet, Set<() => void>>());
export function awaitReview(set: ChangeSet, item: Item, signal: AbortSignal) {
  return new Promise<Item['state']>((resolve) => {
    const updates = watchers.get(set) ?? new Set<() => void>();
    watchers.set(set, updates);
    const end = () => {
      signal.removeEventListener('abort', end);
      updates.delete(check);
      resolve(item.state);
    };
    const check = () => {
      if (item.state !== 'waiting' || signal.aborted) end();
    };
    updates.add(check);
    signal.addEventListener('abort', end, { once: true });
    check();
  });
}

export function saveSet(set: ChangeSet): void {
  cache.set(set.id, set);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir(), `${set.id}.json`), JSON.stringify(set), { mode: 0o600 });
  watchers.get(set)?.forEach((check) => check());
}

/** A change that waited past `WAIT_MS` is dropped, its new text with it. */
function aged(set: ChangeSet, now = Date.now()): ChangeSet {
  if (Date.parse(set.at) + WAIT_MS > now) return set;
  let changed = false;
  for (const i of set.items)
    if (i.state === 'waiting') {
      i.state = 'discarded';
      i.note = 'It waited a day, so Uuli dropped it.';
      delete i.text;
      delete i.blob;
      changed = true;
    }
  if (changed) saveSet(set);
  return set;
}

export function getSet(id: string): ChangeSet | null {
  if (!/^c[0-9a-z]+$/.test(id)) return null;
  const hit = cache.get(id);
  if (hit) return aged(hit);
  try {
    const set = JSON.parse(readFileSync(join(dir(), `${id}.json`), 'utf8')) as ChangeSet;
    cache.set(id, set);
    return aged(set);
  } catch {
    return null;
  }
}

/** Every set with a change in it, of every chat, newest first: Settings' "What Uuli changed". */
export function allSets(): ChangeSet[] {
  if (!existsSync(dir())) return [];
  const out: ChangeSet[] = [];
  for (const f of readdirSync(dir())) {
    if (!f.endsWith('.json')) continue;
    const set = getSet(f.slice(0, -5));
    if (set?.items.length) out.push(set);
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Every set of a chat, oldest first. */
export function setsOf(chat: string): ChangeSet[] {
  if (!existsSync(dir())) return [];
  const out: ChangeSet[] = [];
  for (const f of readdirSync(dir())) {
    if (!f.endsWith('.json')) continue;
    const set = getSet(f.slice(0, -5));
    if (set && set.chat === chat && set.items.length) out.push(set);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export function newSet(
  chat: string,
  mode: ChangeSet['mode'],
  folder?: string,
  sessionId?: string
): ChangeSet {
  const task = workers.get(chat)?.task.id;
  const set: ChangeSet = {
    ...(task ? { workerTask: task } : {}),
    id: newId('c'),
    chat,
    message: null,
    at: new Date().toISOString(),
    mode,
    ...(folder ? { folder } : {}),
    ...(sessionId ? { sessionId } : {}),
    items: []
  };
  return set;
}

/** Ties the chat's sets that have no answer yet to the answer just saved. */
export function linkSets(
  chat: string,
  message: string | null,
  previous: string | null = null
): void {
  for (const set of setsOf(chat))
    if (set.message === previous) {
      set.message = message;
      saveSet(set);
    }
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * The codes given out and not yet spent, in this process only. Held on globalThis so a code
 * reload in development keeps them.
 */
const given: Map<string, string> = ((
  globalThis as { uuliApplyCodes?: Map<string, string> }
).uuliApplyCodes ??= new Map());

// Bind the click to the exact proposal, including later edits to the same item.
// Linking the final answer and rereading an unchanged card preserve its code.
const approvalHash = (set: ChangeSet, code: string) =>
  hash(JSON.stringify([code, set.id, set.items.filter((item) => item.state === 'waiting')]));

export function codeFor(set: ChangeSet): string {
  const had = given.get(set.id);
  if (had && codeOk(set, had)) return had;
  const code = randomBytes(18).toString('base64url');
  given.set(set.id, code);
  set.code = approvalHash(set, code);
  saveSet(set);
  return code;
}

const codeOk = (set: ChangeSet, code: unknown) =>
  typeof code === 'string' && !!set.code && approvalHash(set, code) === set.code;

/** What a waiting change makes a file read as, in this turn: its text, gone, or nothing waiting. */
export function overlay(
  set: ChangeSet | null,
  path: string
): { text: string } | { gone: true } | null {
  if (!set) return null;
  for (const i of [...set.items].reverse()) {
    if (i.state !== 'waiting') continue;
    if (i.kind === 'move' && i.path === path) return { gone: true };
    if (i.kind === 'move' && i.to === path && i.base) {
      const was = image(i.base);
      return was ? { text: was.toString('utf8') } : null;
    }
    if (i.path === path) {
      // A waiting document reads as its review text.
      if (i.blob) {
        const src = i.doc ? image(i.doc.source) : null;
        return src ? { text: src.toString('utf8') } : null;
      }
      return i.text === null || i.text === undefined ? { gone: true } : { text: i.text };
    }
  }
  return null;
}

// Read back the slide text only for an unchanged presentation from this chat.
// The caller has already checked read access, titles-only folders, size and cloud status.
export function savedSlideText(chat: string, path: string): string | null {
  const item = setsOf(chat)
    .flatMap((s) => s.items)
    .findLast((i) => i.path === path && i.state === 'applied');
  if (!item?.doc || !item.last || hashNow(path) !== item.last) return null;
  const source = image(item.doc.source);
  if (!source) return null;
  return source
    .toString('utf8')
    .replace(/^!\[([^\]\n]*)\]\((?:generated|drawing):\d+\)\s*$/gm, '[Image: $1]');
}

/** The diff a card shows for one file item. */
export function diffOf(set: ChangeSet, item: Item): DiffLine[] {
  if (!['edit', 'write', 'create', 'delete'].includes(item.kind) || item.binary) return [];
  const read = (h: string | null | undefined) => (h ? (image(h)?.toString('utf8') ?? null) : null);
  const before = read(item.base);
  const after = item.state === 'waiting' ? (item.text ?? null) : read(item.last);
  return shownDiff(before, after);
}

/** Records a waiting change of one file, merged with what waits for it already in this set. */
export function wait(
  set: ChangeSet,
  c: {
    kind: 'edit' | 'write' | 'create' | 'delete';
    path: string;
    shown: string;
    root: string;
    base: string | null;
    baseText: string | null;
    checkAfterApply?: boolean;
    allowSessionSaving?: boolean;
    dirty?: boolean;
    text: string | null;
    why?: string | null;
    /** New bytes for a file that is not text, in place of `text`. */
    bytes?: Buffer;
    /** The file was or will be no text file: no line counts. */
    binary?: boolean;
    doc?: Item['doc'];
    folder?: string;
  }
): Item {
  if (c.baseText !== null) keepImage(Buffer.from(c.baseText, 'utf8'));
  const item = c.bytes || c.binary ? waitBinary(set, c) : waitText(set, c);
  if (c.folder || c.dirty || c.allowSessionSaving || item.allowSessionSaving) {
    if (c.allowSessionSaving) item.allowSessionSaving = true;
    else delete item.allowSessionSaving;
    if (c.folder) item.folder = c.folder;
    if (c.dirty) item.dirty = true;
    saveSet(set);
  }
  if (c.checkAfterApply || set.checkAfterApply) {
    set.checkAfterApply = c.checkAfterApply ? hash(JSON.stringify(set.items)) : undefined;
    saveSet(set);
  }
  return item;
}

// A partial Apply, a later command or a changed proposal invalidates the pause.
// Return only the count so a card showing part of a batch cannot offer to resume it.
export function checksWaiting(set: ChangeSet) {
  if (
    !set.message ||
    !set.checkAfterApply ||
    set.checkAfterApply !== hash(JSON.stringify(set.items))
  )
    return 0;
  if (
    set.items.some(
      (i) =>
        i.state !== 'applied' &&
        (i.state !== 'waiting' ||
          i.folder ||
          i.binary ||
          !['edit', 'create', 'write'].includes(i.kind))
    )
  )
    return 0;
  return set.items.filter((i) => i.state === 'waiting').length;
}

function waitText(set: ChangeSet, c: Parameters<typeof wait>[1]): Item {
  const had = set.items.find(
    (i) => i.state === 'waiting' && i.path === c.path && i.kind !== 'move'
  );
  const { added, removed } = counts(
    had ? (had.base ? (image(had.base)?.toString('utf8') ?? null) : null) : c.baseText,
    c.text
  );
  if (had) {
    had.text = c.text;
    had.added = added;
    had.removed = removed;
    had.kind = c.text === null ? 'delete' : had.kind === 'create' ? 'create' : c.kind;
    if (c.why) had.why = c.why;
    saveSet(set);
    return had;
  }
  const item: Item = {
    id: newId('i'),
    at: new Date().toISOString(),
    kind: c.kind,
    path: c.path,
    shown: c.shown,
    root: c.root,
    state: 'waiting',
    added,
    removed,
    base: c.base,
    text: c.text,
    ...(c.why ? { why: c.why } : {})
  };
  set.items.push(item);
  saveSet(set);
  return item;
}

/** A waiting change of a file that is not text: its bytes kept by hash, no line counts. */
function waitBinary(set: ChangeSet, c: Parameters<typeof wait>[1]): Item {
  const blob = c.bytes ? keepImage(c.bytes) : undefined;
  const had = set.items.find(
    (i) => i.state === 'waiting' && i.path === c.path && i.kind !== 'move'
  );
  const fields = {
    added: 0,
    removed: 0,
    binary: true as const,
    ...(blob ? { blob } : {}),
    ...(c.doc ? { doc: c.doc } : {})
  };
  if (had) {
    delete had.text;
    delete had.blob;
    delete had.doc;
    Object.assign(had, fields, {
      kind: !blob ? 'delete' : had.kind === 'create' ? 'create' : c.kind
    });
    if (!blob) had.text = null;
    if (c.why) had.why = c.why;
    saveSet(set);
    return had;
  }
  const item: Item = {
    id: newId('i'),
    at: new Date().toISOString(),
    kind: c.kind,
    path: c.path,
    shown: c.shown,
    root: c.root,
    state: 'waiting',
    base: c.base,
    ...(blob ? {} : { text: null }),
    ...fields,
    ...(c.why ? { why: c.why } : {})
  };
  set.items.push(item);
  saveSet(set);
  return item;
}

/** Records one applied file step in a session set, merged with the file's item if it has one. */
export function applied(
  set: ChangeSet,
  c: {
    kind: 'edit' | 'write' | 'create' | 'delete';
    path: string;
    shown: string;
    root: string;
    step: StepState | { id: string; before: string | null; after: string | null };
    dirty?: boolean;
    why?: string | null;
    binary?: boolean;
    doc?: Item['doc'];
  }
): Item {
  const had = set.items.find(
    (i) =>
      i.state === 'applied' &&
      i.path === c.path &&
      ['edit', 'write', 'create', 'delete'].includes(i.kind)
  );
  const read = (h: string | null | undefined) => (h ? (image(h)?.toString('utf8') ?? null) : null);
  if (had) {
    had.steps = [...(had.steps ?? []), c.step.id];
    had.last = c.step.after;
    if (c.binary || had.binary) {
      had.binary = true;
      if (c.doc) had.doc = c.doc;
      if (c.step.after === null) had.kind = 'delete';
      saveSet(set);
      return had;
    }
    const n = counts(read(had.base), read(c.step.after));
    had.added = n.added;
    had.removed = n.removed;
    if (c.step.after === null) had.kind = 'delete';
    saveSet(set);
    return had;
  }
  const n = c.binary ? { added: 0, removed: 0 } : counts(read(c.step.before), read(c.step.after));
  const item: Item = {
    id: newId('i'),
    at: new Date().toISOString(),
    kind: c.kind,
    path: c.path,
    shown: c.shown,
    root: c.root,
    state: 'applied',
    added: n.added,
    removed: n.removed,
    base: c.step.before,
    last: c.step.after,
    steps: [c.step.id],
    ...(c.dirty ? { dirty: true } : {}),
    ...(c.why ? { why: c.why } : {}),
    ...(c.binary ? { binary: true as const } : {}),
    ...(c.doc ? { doc: c.doc } : {})
  };
  set.items.push(item);
  saveSet(set);
  return item;
}

/** Adds an item that is not a file change (a command, a check, a commit, a move). */
export function addItem(set: ChangeSet, item: Omit<Item, 'id'>): Item {
  const i = { id: newId('i'), at: new Date().toISOString(), ...item };
  set.items.push(i);
  saveSet(set);
  return i;
}

export const SET_WORDS = {
  othersRead: 'Uuli read content from other sources in this chat. Please review before approving.',
  code: 'Uuli could not verify that version. No files changed. Review the latest changes and try again.',
  none: 'No changes are waiting for approval.'
} as const;

/** Applies what waits in a set, or only the items named, on the page's click with its code. */
export function applySet(
  set: ChangeSet,
  code: unknown,
  access: AccessChoice | null,
  only?: string[],
  autoSave = false
): { ok: boolean; message?: string; applied: number; skipped: number } {
  if (!codeOk(set, code)) return { ok: false, message: SET_WORDS.code, applied: 0, skipped: 0 };
  // A session grant must come from one eligible, versioned review.
  if (
    autoSave &&
    (!set.sessionId ||
      only?.length !== 1 ||
      !set.items.some(
        (i) =>
          i.id === only[0] &&
          i.state === 'waiting' &&
          i.allowSessionSaving &&
          !i.folder &&
          i.root === set.folder &&
          ['create', 'edit', 'write'].includes(i.kind)
      ))
  )
    return { ok: false, message: SET_WORDS.code, applied: 0, skipped: 0 };
  // The code is spent: the next Apply needs a new one from the page.
  delete set.code;
  given.delete(set.id);
  const current = sessionOf(set.chat);
  if (current && workerMode(current) === 'plan')
    return {
      ok: false,
      message: 'This worker is in Plan mode. No files changed.',
      applied: 0,
      skipped: 0
    };
  if (set.sessionId && current?.id !== set.sessionId)
    return {
      ok: false,
      message: 'This work session ended. Ask again in the current checkout.',
      applied: 0,
      skipped: 0
    };
  const roots = writeRoots(access, current?.folder ?? null).filter(
    (root) => !current?.worktree || root.session
  );
  let n = 0;
  let skipped = 0;
  for (const i of set.items) {
    if (i.state !== 'waiting' || (only && !only.includes(i.id))) continue;
    // A change in a folder the user has not said Yes to stays waiting for that.
    if (i.folder) continue;
    // A move, a delete and a file that is not text take any kind of file; a text change, text only.
    // A move takes any size too: it is a rename.
    const any = i.kind === 'move' ? 'move' : !!i.binary || i.kind === 'delete';
    const c = checkWrite(i.shown, access, roots, any);
    // Match the original move check. The destination does not yet exist, so its
    // file type check needs the current source size (in particular for Keynote).
    const size = i.to && c.ok ? lstatSync(c.path, { throwIfNoEntry: false })?.size : undefined;
    const c2 = i.to ? checkWrite(i.toShown ?? i.to, access, roots, any, size) : null;
    if (!c.ok || (c2 && !c2.ok)) {
      i.state = 'skipped';
      i.note =
        WRITE_REFUSED[!c.ok ? c.why : (c2 as { ok: false; why: keyof typeof WRITE_REFUSED }).why];
      skipped++;
      continue;
    }
    const bytes = i.blob ? image(i.blob) : null;
    if (i.blob && !bytes) {
      i.state = 'skipped';
      i.note = 'What Uuli made for this is no longer kept, so nothing changed.';
      skipped++;
      continue;
    }
    const r =
      i.kind === 'move'
        ? applyMove({ set: set.id, chat: set.chat, from: i.path, to: i.to! })
        : applyFile({
            set: set.id,
            chat: set.chat,
            kind: i.kind as 'edit' | 'write' | 'create' | 'delete',
            path: i.path,
            text: bytes ?? i.text ?? null,
            expect: i.base ?? null
          });
    if (r.ok) {
      i.state = 'applied';
      i.steps = [r.step.id];
      i.last = r.step.after;
      delete i.text;
      delete i.blob;
      n++;
    } else {
      i.state = 'skipped';
      i.note = r.message;
      skipped++;
    }
  }
  saveSet(set);
  if (autoSave && n === 1 && set.sessionId && !setSessionSaving(set.chat, set.sessionId, 'auto'))
    return {
      ok: false,
      message: 'File saved. The session ended before automatic saving could start.',
      applied: n,
      skipped
    };
  return {
    ok: n + skipped > 0,
    ...(n + skipped ? {} : { message: SET_WORDS.none }),
    applied: n,
    skipped
  };
}

/** The folders a set's waiting changes wait for the user's Yes to, as real paths. */
export const foldersAsked = (set: ChangeSet): string[] => [
  ...new Set(set.items.filter((i) => i.state === 'waiting' && i.folder).map((i) => i.folder!))
];

/**
 * The user's answer to "Let Uuli save in <folder>?" under a set. Yes: the changes waiting for it
 * now wait only for Apply (the route adds the folder first). No: they are dropped.
 */
export function answerFolder(set: ChangeSet, folder: string, yes: boolean): number {
  let n = 0;
  for (const i of set.items)
    if (i.state === 'waiting' && i.folder === folder) {
      n++;
      delete i.folder;
      if (!yes) {
        i.state = 'discarded';
        delete i.text;
        delete i.blob;
      }
    }
  saveSet(set);
  return n;
}

/** Drops what waits in a set, on the page's click with its code. */
export function discardSet(
  set: ChangeSet,
  code: unknown,
  only?: string[]
): { ok: boolean; message?: string } {
  if (!codeOk(set, code)) return { ok: false, message: SET_WORDS.code };
  delete set.code;
  given.delete(set.id);
  for (const i of set.items)
    if (i.state === 'waiting' && (!only || only.includes(i.id))) {
      i.state = 'discarded';
      delete i.text;
      delete i.blob;
    }
  saveSet(set);
  return { ok: true };
}

/** Undoes one item: each of its steps, newest first. */
export async function undoItem(
  set: ChangeSet,
  item: Item
): Promise<{ ok: boolean; message?: string }> {
  if (item.previewOnly || item.state !== 'applied')
    return { ok: false, message: 'That change is not applied.' };
  const byId = new Map(steps().map((s) => [s.id, s]));
  if (item.steps?.some((id) => !byId.has(id)))
    return finish(set, item, false, 'The Undo history for this change has expired.');
  for (const id of [...(item.steps ?? [])].reverse()) {
    const s = byId.get(id);
    if (!s || s.undone || !s.done) continue;
    if (s.kind === 'commit') {
      const r = await undoCommit(s);
      if (!r.ok) return finish(set, item, false, r.message);
    } else if (s.kind === 'command') {
      if (!s.snapshot) continue;
      const back = await restoreSnapshot(s.snapshot);
      if (!back) return finish(set, item, false, 'The folder as it was is no longer kept.');
      recordUndo(s.id, true);
    } else {
      const r = undoFile(s);
      if (!r.ok) return finish(set, item, false, r.message);
    }
  }
  return finish(set, item, true);
}

function finish(set: ChangeSet, item: Item, ok: boolean, message?: string) {
  if (ok) {
    item.state = 'undone';
    delete item.note;
  } else item.note = message;
  saveSet(set);
  return ok ? { ok } : { ok, message };
}

/** Undoes every applied item of a set, newest first. */
export async function undoSet(set: ChangeSet): Promise<{ undone: number; left: string[] }> {
  let undone = 0;
  const left: string[] = [];
  for (const i of [...set.items].reverse()) {
    if (i.previewOnly || i.state !== 'applied') continue;
    const r = await undoItem(set, i);
    if (r.ok) undone++;
    else left.push(`${i.shown}: ${r.message}`);
  }
  return { undone, left };
}

/** Never stage a directory, a link or another checkout into the parent repo. */
export function projectPath(folder: string, rel: string): boolean {
  if (sep === '\\' && !gitFileName(rel)) return false;
  const parts = rel.split('/');
  let dir = folder;
  const target = join(folder, rel);
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /^(?:\.worktrees|.*\.git)$/i.test(part))
      return false;
    dir = join(dir, part);
    let info;
    try {
      info = lstatSync(dir, { throwIfNoEntry: false });
    } catch {
      return false;
    }
    if (info && !(dir === target ? info.isFile() : info.isDirectory())) return false;
    if (
      info?.isDirectory() &&
      (existsSync(join(dir, '.git')) ||
        (existsSync(join(dir, 'HEAD')) &&
          existsSync(join(dir, 'objects')) &&
          existsSync(join(dir, 'refs'))))
    )
      return false;
  }
  return true;
}

// Bind a command's review to the file it left, without reading generated files into memory.
export function commandVersion(path: string) {
  try {
    const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!s) return null;
    if (s.isFile()) return `file:${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.mode}`;
  } catch {
    // An unreadable path cannot be verified as a deletion.
  }
  return 'unverified';
}

/** Undo keeps all effects, including partial checkouts. A commit needs current, attributable changes. */
export async function sessionFiles(
  session: Session,
  purpose: 'tool' | 'review' = 'tool',
  includeCounts = false
) {
  const native = purpose === 'review' && session.preset?.native;
  const { chat, folder } = session;
  // Match Git's POSIX status paths without treating a literal backslash on Unix as a separator.
  const gitPath = (path: string) => relative(folder, path).split(sep).join('/');
  const checkedRoot = () => {
    if (!native) return true;
    return matchesCheckoutIdentity(folder, native.root);
  };
  const versions = new Map<string, string | null>();
  const skipped = new Map<string, string>();
  // A successful command from an older build can lack versions. Only the user can include it.
  const unrecorded = new Set<string>();
  const reviewable = new Set<string>();
  const manual = new Set<string>();
  const dirty = new Set<string>();
  const record = (
    rel: string,
    version: string | null | undefined,
    overlap?: boolean,
    failed = false,
    legacyCommand = false
  ) => {
    if (rel.startsWith('../')) return;
    const exclude = (reason: string) => {
      if (legacyCommand && !failed && !overlap && !dirty.has(rel) && !skipped.has(rel))
        unrecorded.add(rel);
      else unrecorded.delete(rel);
      skipped.set(rel, reason);
      versions.delete(rel);
    };
    if (failed) {
      reviewable.add(rel);
      return exclude('This command failed or timed out. Its changes may be incomplete.');
    }
    if (version === undefined)
      return exclude(
        'Uuli didn’t record file versions for this command, so it can’t verify later edits.'
      );
    if (version === 'unverified' || !projectPath(folder, rel))
      return exclude('Uuli couldn’t verify a regular file in this project.');
    if (overlap && !versions.has(rel)) {
      dirty.add(rel);
      unrecorded.delete(rel);
    }
    versions.set(rel, version);
  };
  for (const set of native ? [] : setsOf(chat)) {
    if (set.folder !== folder) continue;
    // Older sessions only recorded a folder. Keep their Undo, never infer commit permission.
    if (!set.sessionId && set.at >= session.started) {
      for (const item of set.items) {
        if (item.previewOnly || item.state !== 'applied' || item.kind === 'commit') continue;
        for (const f of item.changed ?? [gitPath(item.path)]) {
          reviewable.delete(f);
          unrecorded.delete(f);
          skipped.set(f, 'Uuli couldn’t verify which session made this change.');
        }
      }
    }
    if (set.sessionId !== session.id) continue;
    for (const i of set.items) {
      if (i.previewOnly || i.state !== 'applied') continue;
      if (i.kind === 'command' || i.kind === 'check') {
        i.changed?.forEach((rel, index) => {
          record(
            rel,
            i.versions?.[index],
            i.overlaps?.includes(rel) ?? i.dirty,
            i.code !== 0 || !!i.timedOut,
            i.versions === undefined
          );
          if (i.reviewOnly) manual.add(rel);
        });
      } else if (i.kind === 'commit') {
        // Retire only the paths in this commit. The rest can be committed separately.
        for (const path of i.changed ?? [...versions.keys()]) {
          versions.delete(path);
          dirty.delete(path);
          reviewable.delete(path);
          manual.delete(path);
          skipped.delete(path);
          unrecorded.delete(path);
        }
      } else {
        record(gitPath(i.path), i.kind === 'move' ? null : i.last, i.dirty);
        if (i.to) record(gitPath(i.to), i.last, i.dirty);
      }
    }
  }
  // Native tools have no journal. List live changes for the user's review only.
  const [{ branch, parent }, status] = await Promise.all([
    checkout(folder),
    !checkedRoot()
      ? null
      : includeCounts || native || versions.size || skipped.size
        ? gitStatus(folder)
        : new Map<string, string>()
  ]);
  if (native && status) {
    const home = readHome();
    for (const [path, state] of status) {
      const full = join(folder, path);
      if (
        !home ||
        !projectPath(folder, path) ||
        refusalOf(full, home) ||
        /[\p{C}\uFFFD]/u.test(path)
      )
        skipped.set(path, 'Review this path directly in Git.');
      else if (![' M', ' D', 'M ', 'A ', '??'].includes(state))
        skipped.set(path, 'Review staged deletions, partial changes and conflicts in Git.');
      else record(path, commandVersion(full));
    }
  }
  const candidates = [...versions.keys()].filter((f) => status?.has(f) && !skipped.has(f)).sort();
  const matches = (rel: string) => {
    if (!projectPath(folder, rel)) return false;
    const version = versions.get(rel);
    const path = join(folder, rel);
    return version === null
      ? !existsSync(path)
      : version?.startsWith('file:')
        ? commandVersion(path) === version
        : version?.startsWith('stat:')
          ? statPrint(path) === version
          : hashNow(path) === version;
  };
  const files = candidates.filter((f) => {
    if (!dirty.has(f) && matches(f)) return true;
    reviewable.add(f);
    skipped.set(f, 'These files may include edits made outside this session.');
    return false;
  });
  // The tool still stops on overlaps. The panel can commit the other files individually.
  const blocked = files.length !== candidates.length;
  const home = readHome();
  const unverifiedVersion = (file: string) => {
    if (!home || !projectPath(folder, file)) return;
    const path = join(folder, file);
    if (refusalOf(path, home)) return;
    const current = commandVersion(path);
    return current?.startsWith('file:') ? current : undefined;
  };
  const optional = new Map<string, string>();
  const outside = new Map<string, string[]>();
  const choices = new Map<string, string[]>();
  for (const [file, reason] of skipped) {
    if (!status?.has(file)) continue;
    const current =
      unrecorded.has(file) || reviewable.has(file) ? unverifiedVersion(file) : undefined;
    if (current) {
      optional.set(file, current);
      const group = choices.get(reason) ?? [];
      group.push(file);
      choices.set(reason, group);
      continue;
    }
    const group = outside.get(reason) ?? [];
    group.push(file);
    outside.set(reason, group);
  }
  const exclusions = Array.from(outside, ([reason, paths]) => ({
    reason,
    paths: paths.sort(),
    selectable: false
  }));
  for (const [reason, paths] of choices) {
    exclusions.unshift({ reason, paths: paths.sort(), selectable: true });
  }
  const review = hash(
    JSON.stringify([
      session.id,
      native ? [native.root, native.generation, ...(status ?? [])] : null,
      branch,
      parent,
      files.map((f) => [f, versions.get(f)]),
      [...optional]
    ])
  );
  const sameCheckout = (ref: string, head: string) => {
    const active = sessionOf(chat);
    if (!isRepo(folder) || branch !== ref || head !== parent || active?.id !== session.id)
      return false;
    if (!native) return true;
    const grant = active.preset?.native;
    return (
      checkedRoot() &&
      !!grant &&
      matchesCheckoutIdentity(folder, grant.root) &&
      grant.generation === native.generation
    );
  };
  const stillCurrent = (ref: string, head: string) =>
    !blocked && sameCheckout(ref, head) && files.every(matches);

  // The browser can narrow this review, never supply new paths or grant the AI permission.
  function select(requested: unknown, confirmed: unknown) {
    if (
      !Array.isArray(requested) ||
      !requested.length ||
      requested.length > files.length + optional.size
    )
      return null;
    const allowed = new Set(files);
    const selected = new Set<string>();
    for (const f of requested) {
      if (
        typeof f !== 'string' ||
        selected.has(f) ||
        (!allowed.has(f) && !(confirmed === true && optional.has(f)))
      )
        return null;
      selected.add(f);
    }
    const paths = [...selected].sort();
    return {
      files: paths,
      stillCurrent: (ref: string, head: string) =>
        sameCheckout(ref, head) &&
        paths.every((f) =>
          optional.has(f) ? unverifiedVersion(f) === optional.get(f) : matches(f)
        )
    };
  }
  return {
    branch: branch || parent.slice(0, 8),
    parent,
    files,
    blocked,
    review,
    stillCurrent,
    counts: includeCounts && status && isRepo(folder) ? changeCounts(status.values()) : undefined,
    unavailable: !status || !isRepo(folder) || (!branch && !parent),
    select,
    reviewOnly: !!native || files.some((f) => manual.has(f)),
    exclusions,
    excluded: exclusions.reduce((sum, group) => sum + group.paths.length, 0)
  };
}

/** Kinds of file that run, install or lead elsewhere when opened: only shown in Finder, never opened. */
export const NEVER_OPEN =
  /\.(app|command|sh|bash|zsh|csh|fish|tool|terminal|workflow|action|scpt|scptd|applescript|pkg|mpkg|dmg|jar|webloc|inetloc|fileloc|url|prefpane|kext|plugin|bundle|framework|dylib|osax|service|shortcut|mobileconfig|ps1|bat|cmd|exe|msi)$/i;

/**
 * What the card may offer for an applied file: open it in its default app and show it in Finder,
 * only show it, or nothing (gone, a link, a folder, not applied). Opening is only ever the user's
 * click on the card (rule 4); a file that runs or installs when opened is only shown.
 */
export function openTarget(item: Item): { path: string; open: boolean } | null {
  if (item.state !== 'applied' || !['edit', 'write', 'create', 'move'].includes(item.kind))
    return null;
  const path = item.to ?? item.path;
  let info;
  try {
    info = lstatSync(path);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  const runs =
    (item.doc?.generated && !/\.(pptx|docx|xlsx|pdf|png|jpe?g|gif|wav|txt|md|csv)$/i.test(path)) ||
    NEVER_OPEN.test(path) ||
    (info.mode & 0o111) !== 0 ||
    secondLook(relative(item.root, path), null, null, false) !== null;
  return { path, open: !runs };
}

// Resolve only saved, non-executable, reviewable files. Never accept a path from a card.
export function browserTarget(item: Item) {
  if (item.previewOnly || !item.last || !['create', 'edit', 'write'].includes(item.kind))
    return null;
  const target = openTarget(item);
  if (
    !target ||
    target.path !== item.path ||
    !/\.(html?|pdf|png|gif|jpe?g|webp|wav|mp4|webm|mov|m4v|txt)$/i.test(target.path)
  )
    return null;
  if (!target.open && (!item.doc?.generated || !openTarget({ ...item, doc: undefined })?.open))
    return null;
  return target.path;
}

// A card always shows the version it proposed or saved, even after a later edit.
export function mediaView(i: Item) {
  if (!['create', 'write', 'edit'].includes(i.kind)) return;
  const hash =
    i.state === 'waiting'
      ? (i.blob ?? (typeof i.text === 'string' ? hashOf(i.text) : null))
      : i.state === 'applied'
        ? i.last
        : null;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return;
  const type = /[.]html?$/i.test(i.path)
    ? 'html'
    : /[.]svg$/i.test(i.path)
      ? 'image'
      : !i.doc || !i.binary
        ? null
        : /[.]wav$/i.test(i.path)
          ? 'audio'
          : videoPath(i.path)
            ? 'video'
            : /[.]pdf$/i.test(i.path)
              ? 'pdf'
              : /[.](png|jpe?g|webp|gif)$/i.test(i.path)
                ? 'image'
                : null;
  if (!type || (i.doc && i.doc.bytes > (type === 'video' ? ANY_MAX_BYTES : 24 * 1024 * 1024)))
    return;
  return { type, revision: hashOf(i.id + hash).slice(0, 16) } as const;
}

// The card can show only the bytes Uuli made for this item. Never open a path from the request.
function previewHash(item: Item) {
  if (
    !item.binary ||
    !item.doc ||
    !['create', 'write'].includes(item.kind) ||
    !/\.(png|jpe?g|gif|webp)$/i.test(item.path)
  )
    return null;
  const hash = item.state === 'waiting' ? item.blob : item.state === 'applied' ? item.last : null;
  return hash && /^[0-9a-f]{64}$/.test(hash) ? hash : null;
}

export function pictureOf(set: ChangeSet, id: string) {
  const item = set.items.find((i) => i.id === id);
  const hash = item && previewHash(item);
  const bytes = hash && image(hash);
  if (!bytes) return null;
  const type = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? 'image/png'
    : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
      ? 'image/jpeg'
      : /^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))
        ? 'image/gif'
        : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
          ? 'image/webp'
          : null;
  return type ? { type, bytes } : null;
}

// Older item ids contain the creation time followed by eight random hex digits.
function itemTime(id: string, fallback: string) {
  const stamp = /^i([0-9a-z]{8})[0-9a-f]{8}$/.exec(id);
  return stamp ? new Date(parseInt(stamp[1], 36)).toISOString() : fallback;
}

/** The most review text the card shows. */
const SOURCE_SHOWN = 200_000;

/**
 * A set as the page shows it: no new text or hashes, each file item with its diff, and a document
 * with its review text.
 */
export function setView(set: ChangeSet) {
  const expired = Date.parse(set.at) < Date.now() - KEEP_DAYS * 86_400_000;
  return {
    ...(expired ? { expired: true } : {}),
    id: set.id,
    message: set.message,
    checksWaiting: checksWaiting(set) || undefined,
    sessionId: set.sessionId,
    at: set.at,
    mode: set.mode,
    // "Let Uuli save in <folder>?": the folders its waiting changes need the user's Yes to.
    asks: foldersAsked(set).map((path) => ({ path, shown: shown(path, readHome()) })),
    items: set.items.map((i) => {
      const { text: _t, base: _b, last: _l, steps: _s, blob: _o, versions: _v, doc, ...rest } = i;
      // A pending card from an earlier version keeps its original explanation on disk.
      if (rest.why?.includes('your Apply'))
        rest.why = rest.why.startsWith("Someone else's words")
          ? SET_WORDS.othersRead
          : rest.why.replace('your Apply', 'your approval');
      const picture = !!previewHash(i);
      const source =
        doc && !picture && !i.previewOnly
          ? image(doc.source)?.toString('utf8').slice(0, SOURCE_SHOWN)
          : undefined;
      return {
        ...rest,
        at: i.at ?? itemTime(i.id, set.at),
        ...(_s && _s.length > 1 ? { revisions: _s.length } : {}),
        media: expired ? undefined : mediaView(i),
        ...(picture ? { picture: true } : {}),
        ...(doc
          ? {
              doc: {
                name: doc.name,
                bytes: doc.bytes,
                ...(doc.pages ? { pages: doc.pages } : {}),
                ...(doc.detail ? { detail: doc.detail } : {})
              },
              ...(source !== undefined ? { source } : {})
            }
          : {}),
        browser: !expired && !!browserTarget(i),
        opens: ((t): 'open' | 'show' | null => (t ? (t.open ? 'open' : 'show') : null))(
          openTarget(i)
        ),
        diff: expired ? [] : diffOf(set, i)
      };
    })
  };
}
