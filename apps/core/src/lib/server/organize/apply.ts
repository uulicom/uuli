// Uuli's hands on this computer: after a yes to one group, move its files into a folder or to the
// Trash through Finder (so Put Back works), or write a draft; journal every step and undo a batch
// from it. Never a permanent delete, never outside the picked folders, never over an existing
// file, never through a symlink. Windows: the Recycle Bin. Linux: the freedesktop home Trash.
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  type Stats,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { uuliHome } from '@uuli/memory';
import {
  filesInUse,
  isUnavailable,
  linuxTrashDir,
  lockedFiles,
  os,
  restoreFromTrash,
  showInFolder,
  trashFiles,
  unavailable,
  type Unavailable
} from '@uuli/platform';
import type {
  ApplyResult,
  Approval,
  JournalBatch,
  SkippedFile,
  UndoResult
} from '#lib/organize/types.ts';
import { NO_HOME, readHome } from '../homes.ts';
import { latestPlan, visibleName, type Plan, type PlanFile } from './plan.ts';
import { cloudOnlyFiles, type CloudCheck } from './scan.ts';
import { here } from '../words.ts';

export interface ApplyOptions {
  /** The plan to act on; the latest one when left out. */
  plan?: Plan | null;
  /** The journal file; `UULI_HOME/organize/journal.jsonl` when left out. */
  journal?: string;
  /** The Trash to use; the system's own when left out. */
  trash?: { dir: string; move: TrashMove };
  /** Finds the files kept only in the cloud; this system's own check when left out. */
  cloudOnly?: CloudCheck;
}

/** Moves files to the Trash; answers where each landed, or null for one it could not move. */
type TrashMove = (paths: string[]) => Promise<(string | null)[]>;

/** Where a draft's batch says it went: a folder's name, never a path (none reaches the page). */
const DRAFTS_WHERE = 'Uuli Drafts';

type Line =
  | {
      type: 'batch';
      id: string;
      at: string;
      title: string;
      action: JournalBatch['action'];
      where: string;
    }
  // `from` is null for a draft; only then `sha256` is set, so Undo can tell a draft was changed.
  | {
      type: 'file';
      batch: string;
      from: string | null;
      to: string;
      bytes: number;
      private: boolean;
      sha256?: string;
    }
  // Written before each move, so a crash before its `file` line still leaves Undo a record. For
  // the Trash, `to` is the Trash folder: Finder names the file's place only after the move.
  | { type: 'intent'; batch: string; from: string; to: string; bytes: number; private: boolean }
  // Written before a draft, with its hash: after a crash, a file at `to` is Uuli's if it matches.
  | {
      type: 'intent';
      batch: string;
      from: null;
      to: string;
      bytes: number;
      private: false;
      sha256: string;
    }
  | { type: 'dirs'; batch: string; created: string[] }
  // Written after a batch's last result. A batch without it was cut off by a crash.
  | { type: 'complete'; batch: string }
  // Written before Undo moves anything: each file's `fileKey`, so a crash partway leaves a record.
  | { type: 'undo-intent'; batch: string; restoring: string[] }
  | { type: 'undo'; batch: string; at: string; restored: string[] };

/** The journal stays in `organize/`, though drafts share it, so every user's History stays. */
export function journalPath(): string {
  return join(uuliHome(), 'organize', 'journal.jsonl');
}

function write(journal: string, line: Line): void {
  mkdirSync(dirname(journal), { recursive: true });
  appendFileSync(journal, JSON.stringify(line) + '\n');
}

function readLines(journal: string): Line[] {
  if (!existsSync(journal)) return [];
  const out: Line[] = [];
  for (const raw of readFileSync(journal, 'utf8').split('\n')) {
    if (!raw.trim()) continue;
    try {
      out.push(JSON.parse(raw) as Line);
    } catch {
      // A torn last line from a crash: the lines before it still count.
    }
  }
  return out;
}

/** How the journal names a file: its old place, or a draft's own. Every Undo site keys on it. */
const fileKey = (f: { from: string | null; to: string }): string => f.from ?? f.to;

const newBatchId = () => `b${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** One action at a time: two clicks never race each other over the same files. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

const inside = (path: string, roots: string[]) =>
  roots.some((r) => path === r || path.startsWith(r + sep));

function taken(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** "Report.pdf" in a folder that already has one becomes "Report 2.pdf", then "Report 3.pdf". */
export function freeName(dir: string, name: string): string {
  if (!taken(join(dir, name))) return join(dir, name);
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 2; ; i++) {
    const candidate = join(dir, `${stem} ${i}${ext}`);
    if (!taken(candidate)) return candidate;
  }
}

/** Every missing folder on the way to `dir`, outermost first, created. */
function makeDirs(dir: string): string[] {
  const missing: string[] = [];
  for (let d = dir; !taken(d); d = dirname(d)) missing.unshift(d);
  mkdirSync(dir, { recursive: true });
  return missing;
}

/**
 * The system's Trash (Finder on the Mac, so Put Back works). Answers where each file landed, or
 * null for one it could not move; where there is no Trash, none moves.
 */
async function systemTrash(paths: string[]): Promise<(string | null)[]> {
  if (paths.length === 0) return [];
  const landed = await trashFiles(paths);
  return isUnavailable(landed) ? paths.map(() => null) : landed;
}

/** Where a Trash move goes, for the journal's intent line. */
const trashDir = () =>
  os === 'linux'
    ? join(linuxTrashDir(), 'files')
    : os === 'win32'
      ? 'Recycle Bin'
      : join(readHome() ?? NO_HOME, '.Trash');

/** Act on one group after the person's yes: only the plan they saw, only the files left picked. */
export function applyGroup(req: Approval, opts: ApplyOptions = {}): Promise<ApplyResult> {
  return serial(async () => {
    const plan = opts.plan === undefined ? latestPlan() : opts.plan;
    const empty = { done: 0, bytes: 0, skipped: [] };
    if (!plan) return { ok: false, message: 'Make a plan first.', ...empty };
    if (plan.id !== req.planId)
      return {
        ok: false,
        message: 'This plan changed since you looked. Look at it again.',
        ...empty
      };
    const group = plan.groups.find((g) => g.id === req.groupId);
    if (!group) return { ok: false, message: 'That group is not in the latest plan.', ...empty };
    const action = group.actions.find((a) => a.kind === req.action);
    if (!action) return { ok: false, message: 'That is not an action for this group.', ...empty };
    const noTrash = action.kind === 'trash' ? unavailable('organize-trash') : null;
    if (noTrash) return { ok: false, message: noTrash.reason, ...empty };
    const wanted = new Set(req.fileIds);
    const files = group.files.filter((f) => wanted.has(f.id));
    if (files.length === 0) return { ok: false, message: 'No files picked.', ...empty };

    const skipped: SkippedFile[] = [];
    const skip = (f: PlanFile, reason: SkippedFile['reason']) =>
      skipped.push({ id: f.id, name: f.private ? null : f.name, reason });

    // Each file must still be the one Uuli proposed: same place, same size, same date.
    const unchanged: { f: PlanFile; st: Stats }[] = [];
    for (const f of files) {
      if (!inside(f.path, plan.roots)) {
        skip(f, 'outside');
        continue;
      }
      let st;
      try {
        st = lstatSync(f.path);
      } catch {
        skip(f, 'missing');
        continue;
      }
      if (!st.isFile() || st.size !== f.bytes || Math.abs(st.mtimeMs - f.mtime) > 1) {
        skip(f, 'changed');
        continue;
      }
      unchanged.push({ f, st });
    }
    // Moving a file kept only in the cloud would download it first.
    const online = await (opts.cloudOnly ?? cloudOnlyFiles)(
      unchanged.map(({ f, st }) => ({ path: f.path, st }))
    );
    const ready: PlanFile[] = [];
    for (const { f } of unchanged) {
      if (online.has(f.path)) skip(f, online.failed ? 'unchecked' : 'cloud');
      else ready.push(f);
    }
    const paths = ready.map((f) => f.path);
    // Where the system cannot say, nothing counts as open; a held file's rename fails on its own.
    const [inUse, lockedNow] = await Promise.all([filesInUse(paths), lockedFiles(paths)]);
    const open = isUnavailable(inUse) ? new Set<string>() : inUse;
    const locked = isUnavailable(lockedNow) ? new Set<string>() : lockedNow;
    const go = ready.filter((f) => {
      if (locked.has(f.path)) skip(f, 'locked');
      else if (open.has(f.path)) skip(f, 'open');
      else return true;
      return false;
    });

    const journal = opts.journal ?? journalPath();
    const batch = newBatchId();
    const where = action.kind === 'trash' ? here.trash : (action.dest ?? 'a folder');
    if (go.length === 0) return { ok: true, done: 0, bytes: 0, skipped };
    write(journal, {
      type: 'batch',
      id: batch,
      at: new Date().toISOString(),
      title: group.title,
      action: action.kind,
      where
    });

    let done = 0;
    let bytes = 0;
    const record = (f: PlanFile, to: string) => {
      write(journal, { type: 'file', batch, from: f.path, to, bytes: f.bytes, private: f.private });
      done++;
      bytes += f.bytes;
    };

    if (action.kind === 'trash') {
      const trash = opts.trash ?? { dir: trashDir(), move: systemTrash };
      for (const f of go)
        write(journal, {
          type: 'intent',
          batch,
          from: f.path,
          to: trash.dir,
          bytes: f.bytes,
          private: f.private
        });
      const landed = await trash.move(go.map((f) => f.path));
      go.forEach((f, i) => (landed[i] ? record(f, landed[i]!) : skip(f, 'failed')));
    } else {
      for (const f of go) {
        const dir = action.dirs?.get(f.id);
        if (!dir || !inside(resolve(dir), plan.roots)) {
          skip(f, 'outside');
          continue;
        }
        try {
          const created = makeDirs(dir);
          if (created.length) write(journal, { type: 'dirs', batch, created });
          const to = freeName(dir, f.name);
          write(journal, {
            type: 'intent',
            batch,
            from: f.path,
            to,
            bytes: f.bytes,
            private: f.private
          });
          renameSync(f.path, to);
          record(f, to);
        } catch {
          skip(f, 'failed');
        }
      }
    }
    write(journal, { type: 'complete', batch });
    return { ok: true, batchId: batch, done, bytes, skipped };
  });
}

/** Write a draft the person asked for in `dir`, under a free name, as one journaled batch. */
export function writeStep(
  req: { title: string; dir: string; name: string; text: string },
  journal = journalPath()
): Promise<{ batchId: string; file: string }> {
  return serial(async () => {
    mkdirSync(req.dir, { recursive: true });
    const to = freeName(req.dir, req.name);
    const { title, text } = req;
    return { batchId: writeDraftFile({ title, to, text }, journal), file: to };
  });
}

/**
 * Write a draft at exactly `to` as one batch (size and SHA-256, never its words): batch, intent,
 * file, file line, `complete`. The intent comes first, so a crash still proves the file is Uuli's.
 *
 * The words go to a hidden file beside `to` (`writingName`), which is then linked in at `to`: a
 * link refuses a name taken since the caller looked, where a rename would replace it, and a draft
 * cut off partway is never visible. A failed write's hidden file is overwritten next time, never
 * deleted; after the link only its hidden name is dropped. On any error the batch is marked
 * complete with no file line, so `fold` never claims a file there.
 * Synchronous, since `writeStep` calls it inside its turn.
 */
export function writeDraftFile(
  req: { title: string; to: string; text: string },
  journal = journalPath()
): string {
  const batch = newBatchId();
  write(journal, {
    type: 'batch',
    id: batch,
    at: new Date().toISOString(),
    title: req.title,
    action: 'write',
    where: DRAFTS_WHERE
  });
  const bytes = Buffer.from(req.text);
  const intent = {
    type: 'intent',
    batch,
    from: null,
    to: req.to,
    bytes: bytes.length,
    private: false,
    sha256: sha256(bytes)
  } as const;
  write(journal, intent);
  try {
    // A name taken before the write leaves nothing of Uuli's; the link refuses one taken during it.
    if (taken(req.to)) throw Object.assign(new Error(`${req.to} exists`), { code: 'EEXIST' });
    const writing = writingName(req.to);
    writeFileSync(writing, bytes);
    linkSync(writing, req.to);
    unlinkSync(writing);
  } catch (e) {
    write(journal, { type: 'complete', batch });
    throw e;
  }
  write(journal, { ...intent, type: 'file' });
  write(journal, { type: 'complete', batch });
  return batch;
}

/** Where a draft is written until it is complete: hidden, in its own folder, named for it. */
const writingName = (to: string) => join(dirname(to), `.${basename(to)}.writing`);

interface Folded {
  head: Extract<Line, { type: 'batch' }>;
  files: Extract<Line, { type: 'file' }>[];
  created: string[];
  restored: Set<string>;
  complete: boolean;
}

function isFile(path: string, singleName = false): boolean {
  try {
    const file = lstatSync(path);
    return file.isFile() && (!singleName || file.nlink === 1);
  } catch {
    return false;
  }
}

type MoveIntent = Extract<Line, { type: 'intent'; from: string }>;
type DraftIntent = Extract<Line, { type: 'intent'; from: null }>;

/** The file at a draft's place is a file and its bytes are the ones Uuli wrote there. */
function asWritten(i: DraftIntent): boolean {
  try {
    const st = lstatSync(i.to);
    return st.isFile() && unchanged(i, st.size);
  } catch {
    return false;
  }
}

function fold(lines: Line[]): Map<string, Folded> {
  const batches = new Map<string, Folded>();
  const moves: [Folded, MoveIntent][] = [];
  const drafts: [Folded, DraftIntent][] = [];
  const undoing: [Folded, string][] = [];
  for (const l of lines) {
    if (l.type === 'batch')
      batches.set(l.id, {
        head: l,
        files: [],
        created: [],
        restored: new Set(),
        complete: false
      });
    const b = l.type === 'batch' ? null : batches.get(l.batch);
    if (!b) continue;
    if (l.type === 'file') b.files.push(l);
    // A draft's intent has no old place, so it never goes through the moves' checks below,
    // which look at `from`.
    else if (l.type === 'intent') {
      if (l.from === null) drafts.push([b, l]);
      else moves.push([b, l]);
    } else if (l.type === 'dirs') b.created.push(...l.created);
    else if (l.type === 'complete') b.complete = true;
    else if (l.type === 'undo-intent') for (const p of l.restoring) undoing.push([b, p]);
    else if (l.type === 'undo') for (const p of l.restored) b.restored.add(p);
  }
  // A draft with no `file` line was cut off after its intent. It counts only while Uuli can prove
  // it wrote it: an Undo took it, or the file there still has the intent's hash. A completed batch
  // without a file line was refused, so the file there is someone else's. Runs before the Undo
  // check below.
  for (const [b, i] of drafts) {
    if (b.complete || b.files.some((f) => fileKey(f) === i.to)) continue;
    const undoStarted = undoing.some(([ub, key]) => ub === b && key === i.to);
    if (b.restored.has(i.to) || (undoStarted && !taken(i.to)) || asWritten(i))
      b.files.push({ ...i, type: 'file' });
  }
  // An Undo cut off partway: a file is back when it sits in its old place and its moved-to place
  // is free. A draft's Undo trashes it, so it is undone when nothing is left where it was written.
  for (const [b, key] of undoing) {
    if (b.restored.has(key)) continue;
    const moved =
      b.files.find((f) => fileKey(f) === key) ??
      moves.find(([ib, i]) => ib === b && i.from === key)?.[1];
    if (!moved || taken(moved.to)) continue;
    if (moved.from === null || isFile(moved.from)) b.restored.add(key);
  }
  // A move with no `file` line was cut off. It happened if an undo brought it back, or its old
  // place is free and the file sits where it was going. For the Trash, a free old place counts
  // only in a batch a crash cut off (a completed one listed every file Finder moved). Such a file
  // keeps the Trash folder as `to`, so Undo reports it gone and Put Back is the way back.
  for (const [b, i] of moves) {
    if (b.files.some((f) => fileKey(f) === i.from)) continue;
    const went = b.head.action === 'trash' ? !b.complete : isFile(i.to);
    if (b.restored.has(i.from) || (went && !taken(i.from))) b.files.push({ ...i, type: 'file' });
  }
  return batches;
}

/** Drafts that were written and still exist, including work saved before Make showed its history. */
export function journalDrafts(dirs: readonly string[]) {
  return [...fold(readLines(journalPath())).values()].reverse().flatMap((batch) => {
    const file = batch.files[0];
    if (
      batch.head.action !== 'write' ||
      !file ||
      batch.restored.has(file.to) ||
      !dirs.includes(dirname(file.to)) ||
      !isFile(file.to, true)
    )
      return [];
    return [{ id: batch.head.id, title: batch.head.title, file: file.to }];
  });
}

/** Past batches, newest first; counts and titles only. `organize` leaves out drafts. */
export function readJournal(journal = journalPath(), only?: 'organize'): JournalBatch[] {
  return [...fold(readLines(journal)).values()]
    .filter((b) => b.files.length > 0 && (only !== 'organize' || b.head.action !== 'write'))
    .map((b) => {
      const back = b.files.filter((f) => b.restored.has(fileKey(f))).length;
      return {
        id: b.head.id,
        at: b.head.at,
        title: visibleName(b.head.title),
        action: b.head.action,
        where: visibleName(b.head.where),
        count: b.files.length,
        bytes: b.files.reduce((s, f) => s + f.bytes, 0),
        undone: back === b.files.length,
        ...(back > 0 && back < b.files.length ? { undoneCount: back } : {})
      };
    })
    .reverse();
}

/** A draft's bytes are still the ones Uuli wrote. */
function unchanged(f: { to: string; bytes: number; sha256?: string }, size: number): boolean {
  return size === f.bytes && sha256(readFileSync(f.to)) === f.sha256;
}

/**
 * Put every file of a batch back where it was. A file whose old place is now taken stays. A draft
 * goes to the Trash only while it is as Uuli wrote it. The moves are journaled first, as apply's
 * are. `trash` is a seam for tests, which never drive Finder.
 */
export function undoBatch(
  batchId: string,
  journal = journalPath(),
  trash: TrashMove = systemTrash
): Promise<UndoResult> {
  return serial(async () => {
    const b = fold(readLines(journal)).get(batchId);
    if (!b)
      return { ok: false, message: 'That batch is not in the journal.', restored: 0, refused: [] };
    const refused: UndoResult['refused'] = [];
    const refuse = (f: Folded['files'][number], reason: UndoResult['refused'][number]['reason']) =>
      refused.push({ name: f.private ? null : basename(fileKey(f)), reason });
    const ready: Folded['files'] = [];
    for (const f of b.files) {
      if (b.restored.has(fileKey(f))) continue;
      let st;
      try {
        st = lstatSync(f.to);
      } catch {
        refuse(f, 'gone');
        continue;
      }
      if (!st.isFile()) refuse(f, 'gone');
      else if (f.from === null && !unchanged(f, st.size)) refuse(f, 'edited');
      else if (f.from !== null && taken(f.from)) refuse(f, 'taken');
      else ready.push(f);
    }
    if (ready.length)
      write(journal, { type: 'undo-intent', batch: batchId, restoring: ready.map(fileKey) });
    const restored: string[] = [];
    const drafts: Folded['files'] = [];
    for (const f of ready) {
      if (f.from === null) {
        drafts.push(f);
        continue;
      }
      try {
        mkdirSync(dirname(f.from), { recursive: true });
        if (b.head.action === 'trash') await restoreFromTrash(f.to, f.from);
        else renameSync(f.to, f.from);
        restored.push(f.from);
      } catch {
        refuse(f, 'failed');
      }
    }
    // A throw here leaves no `undo` line; `fold` reads the draft as undone from `undo-intent`.
    const landed = drafts.length ? await trash(drafts.map((f) => f.to)) : [];
    drafts.forEach((f, i) => {
      if (landed[i]) restored.push(f.to);
      else {
        console.error('uuli: the Trash did not take a draft');
        refuse(f, 'failed');
      }
    });
    if (restored.length)
      write(journal, { type: 'undo', batch: batchId, at: new Date().toISOString(), restored });
    // Folders Uuli made for this batch go too, but only when nothing else is in them.
    for (const d of [...b.created].reverse()) {
      try {
        rmdirSync(d);
      } catch {
        // Not empty, or already gone: it stays.
      }
    }
    return { ok: refused.length === 0, restored: restored.length, refused };
  });
}

/** Open Finder at a file from the latest plan. Only those: an id is all the page has. */
export async function showPlanFile(
  id: string,
  plan = latestPlan()
): Promise<boolean | Unavailable> {
  const file = plan?.groups.flatMap((g) => g.files).find((f) => f.id === id);
  if (!file || !taken(file.path)) return false;
  return showInFolder(file.path);
}
