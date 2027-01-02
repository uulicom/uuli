// Put one chosen version in place of a conflicted file. Another app can save that
// file at any moment, and one that already has it open can save into it even after
// it was moved. So the old file is moved aside and checked, and then kept beside
// the checkout until the checkout itself goes. Nothing is ever written over a name
// that exists.
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';

// The Windows adapter keeps folders with these names out of every status.
const staging = /^\.uuli-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const there = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
export const contentHash = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex');
const hashOf = (path: string) => (there(path) ? contentHash(readFileSync(path)) : null);
const taken = (error: unknown) => (error as NodeJS.ErrnoException).code === 'EEXIST';

/** The file is no longer the one the person chose to replace. */
export class FileChanged extends Error {}

function place(from: string, to: string) {
  try {
    linkSync(from, to);
  } catch (error) {
    // FAT and exFAT have no hard links. Windows can report that as EISDIR.
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR'].includes(code)) throw error;
    copyFileSync(from, to, constants.COPYFILE_EXCL);
  }
  unlinkSync(from);
}

// Next to the checkout: on the same disk, so a move keeps the very file an app has
// open, and outside it, so Git on any system never lists it.
const keptBeside = (root: string) => root + '.uuli-replaced';
type Plan = { file: string; seen: string | null };
const noteIn = (folder: string) => join(folder, 'choice.json');
function writeNote(folder: string, plan: Plan) {
  writeFileSync(noteIn(folder) + '.tmp', JSON.stringify(plan), { flush: true });
  renameSync(noteIn(folder) + '.tmp', noteIn(folder));
}
function readNote(folder: string) {
  const note = noteIn(folder);
  return there(note)?.isFile() ? (JSON.parse(readFileSync(note, 'utf8')) as Plan) : undefined;
}
const beside = (path: string) => path + '.kept-' + randomUUID().slice(0, 8);

/** Keep the replaced file itself, not a copy. Answers where it is now. */
function keep(root: string, old: string, plan: Plan) {
  const folder = join(keptBeside(root), randomUUID());
  mkdirSync(folder, { recursive: true });
  writeNote(folder, plan);
  const kept = join(folder, 'old');
  renameSync(old, kept);
  return kept;
}

/**
 * Bring back every replaced file that an app saved into later, under a new name
 * next to the chosen version, so the next review shows it.
 */
function returnSaves(root: string, allowed: (file: string) => void) {
  const all = keptBeside(root);
  if (!there(all)?.isDirectory()) return;
  for (const name of readdirSync(all)) {
    const folder = join(all, name);
    const plan = readNote(folder);
    const old = join(folder, 'old');
    if (!plan || !there(old)?.isFile() || hashOf(old) === plan.seen) continue;
    allowed(plan.file);
    const path = join(root, plan.file);
    mkdirSync(dirname(path), { recursive: true });
    if (realpathSync(dirname(path)) !== dirname(path)) throw Error('Redirected folder');
    place(old, beside(path));
    rmSync(folder, { recursive: true });
  }
}

/** The checkout is gone. Delete what its choices replaced, but never a later save. */
export function forgetReplaced(root: string) {
  const all = keptBeside(root);
  if (there(root) || !there(all)?.isDirectory()) return;
  for (const name of readdirSync(all)) {
    const folder = join(all, name);
    const old = join(folder, 'old');
    if (there(old) && hashOf(old) !== readNote(folder)?.seen) continue;
    rmSync(folder, { recursive: true });
  }
  if (!readdirSync(all).length) rmdirSync(all);
}

// Every step can stop here. What was moved aside goes back unless the person
// agreed to replace those exact contents and another file has the name.
function settle(root: string, stage: string, plan: Plan) {
  const { file, seen } = plan;
  const old = join(stage, 'old');
  const path = join(root, file);
  const aside = there(old);
  if (aside) {
    const now = there(path);
    const same = now?.ino === aside.ino && now.dev === aside.dev;
    if (!now) {
      mkdirSync(dirname(path), { recursive: true });
      if (realpathSync(dirname(path)) !== dirname(path)) throw Error('Redirected folder');
      if (aside.isFile()) place(old, path);
      else renameSync(old, path);
    } else if (!same && hashOf(old) !== seen) place(old, beside(path));
    else if (!same) keep(root, old, plan);
  }
  rmSync(stage, { recursive: true, force: true });
}

/** Finish or put back a replacement that stopped partway. */
export function settleReplacements(root: string, allowed: (file: string) => void) {
  for (const name of readdirSync(root)) {
    const stage = join(root, name);
    if (!staging.test(name) || !there(stage)?.isDirectory()) continue;
    // Nothing moves before its note is complete.
    if (there(noteIn(stage) + '.tmp')) rmSync(stage, { recursive: true });
    const plan = readNote(stage);
    if (!plan) continue;
    allowed(plan.file);
    settle(root, stage, plan);
  }
  returnSaves(root, allowed);
}

/** Null data deletes the file. `seen` is the hash the person was looking at. */
export function replaceFile(
  root: string,
  file: string,
  seen: string | null,
  data: Buffer | null,
  mode?: string
) {
  const path = join(root, file);
  const stage = join(root, '.uuli-' + randomUUID());
  const [next, old, mine] = ['new', 'old', 'mine'].map((name) => join(stage, name));
  const plan: Plan = { file, seen };
  mkdirSync(stage);
  try {
    writeNote(stage, plan);
    if (data) writeFileSync(next, data, { flag: 'wx', mode: mode === '100755' ? 0o755 : 0o644 });
    if (seen === null ? there(path) : !there(path)) throw new FileChanged();
    if (seen !== null) {
      renameSync(path, old);
      if (hashOf(old) !== seen) throw new FileChanged();
    }
    if (data) {
      mkdirSync(dirname(path), { recursive: true });
      try {
        place(next, path);
      } catch (error) {
        throw taken(error) ? new FileChanged() : error;
      }
    }
    if (seen !== null) {
      const kept = keep(root, old, plan);
      // An app that already had the file open may have saved into it since. That
      // save wins. Any later one stays in the kept file for the next review.
      if (hashOf(kept) !== seen) {
        renameSync(kept, old);
        rmSync(dirname(kept), { recursive: true });
        if (data && there(path)) {
          renameSync(path, mine);
          if (hashOf(mine) !== contentHash(data)) place(mine, path);
        }
        throw new FileChanged();
      }
    }
    rmSync(stage, { recursive: true, force: true });
  } catch (error) {
    settle(root, stage, plan);
    throw error;
  }
}
