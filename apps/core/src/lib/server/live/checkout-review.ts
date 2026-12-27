// A continuation is a snapshot of the on-disk files, not the staging area.
// Keep only a digest between review and approval. Only an explicit move can
// restore source files, after verifying every byte in a fresh isolated copy.
import { createHmac, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  openSync,
  readSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { isUtf8 } from 'node:buffer';
import type { AccessChoice } from '@uuli/contract';
import type { CheckoutReview, CheckoutSelection } from '../../chats/checkout.ts';
import { checkoutIdentity } from './checkout-identity.ts';
import { keepImage, newId, recordStart, recordDone } from './journal.ts';
import { titlesOnlyAt } from './scope.ts';
import { gitFileName } from './worktree-paths.ts';
import { checkWrite, secondLook, WRITE_MAX_BYTES } from './write-scope.ts';

const key = randomBytes(32);
const maxFiles = 120;
const maxBytes = 8 * WRITE_MAX_BYTES;
const unsafeName =
  /[\\\p{Cc}\p{Cf}\ufffd]|(?:^|\/)(?:\.|credentials?\b|secrets?\b|id_rsa|id_ed25519)/iu;
const secret =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-|AKIA|AIza)[\w-]{12,}|(?:password|passwd|secret|token|api[-_]?key|authorization)["']?\s*[:=]\s*["']?[^\s"']{3,}|\bBearer\s+[\w.-]+|[a-z][a-z+.-]{0,15}:\/\/[^\s/:@]+:[^\s/@]+@/i;
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false, bigint: true });

export function isSelection(value: unknown): value is CheckoutSelection {
  const v = value as CheckoutSelection;
  return (
    typeof v?.token === 'string' &&
    /^[a-f0-9]{64}$/.test(v.token) &&
    Array.isArray(v.files) &&
    v.files.length <= maxFiles &&
    v.files.every((f) => typeof f === 'string' && f.length <= 1024) &&
    new Set(v.files).size === v.files.length
  );
}

function ordinary(root: string, file: string, access: AccessChoice, writing: boolean) {
  if (!gitFileName(file) || file.length > 1024 || unsafeName.test(file)) throw Error();
  const path = join(root, file);
  const check = checkWrite(path, access, [{ path: root, kind: 'code', session: true }]);
  if (!check.ok || check.path !== path || titlesOnlyAt(path, access)) throw Error();
  let folder = root;
  if (!stat(folder)?.isDirectory() || realpathSync(folder) !== root) throw Error();
  for (const part of file.split('/').slice(0, -1)) {
    folder = join(folder, part);
    if (writing && !stat(folder)) mkdirSync(folder, { mode: 0o700 });
    if (
      !stat(folder)?.isDirectory() ||
      realpathSync(folder) !== folder ||
      stat(join(folder, '.git'))
    )
      throw Error();
  }
  return path;
}

function fileHandle(path: string, writing: boolean, added: boolean) {
  const before = stat(path);
  const fresh = writing && added;
  if (
    fresh
      ? before
      : !before?.isFile() ||
        before.nlink !== 1n ||
        before.mode & 0o111n ||
        before.size > BigInt(WRITE_MAX_BYTES) ||
        realpathSync(path) !== path
  )
    throw Error();
  const flags = writing
    ? constants.O_WRONLY | (fresh ? constants.O_CREAT | constants.O_EXCL : 0)
    : constants.O_RDONLY;
  const fd = openSync(
    path,
    flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    0o600
  );
  try {
    const info = fstatSync(fd, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      realpathSync(path) !== path ||
      (before &&
        (info.ino !== before.ino || info.dev !== before.dev || info.ctimeNs !== before.ctimeNs))
    )
      throw Error();
    return { fd, info };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

function readEdit(root: string, file: string, access: AccessChoice) {
  const path = ordinary(root, file, access, false);
  if (secondLook(file, null, null, false)) throw Error();
  const { fd, info } = fileHandle(path, false, false);
  try {
    const data = Buffer.alloc(Number(info.size));
    if (
      readSync(fd, data) !== data.length ||
      fstatSync(fd, { bigint: true }).ctimeNs !== info.ctimeNs ||
      !isUtf8(data) ||
      data.includes(0) ||
      secret.test(data.toString('utf8'))
    )
      throw Error();
    return data;
  } finally {
    closeSync(fd);
  }
}

export function reviewedFiles(
  identity: {
    chat: string;
    source: string;
    folder: string;
    common: string;
    branch: string;
    sha: string;
    resume: boolean;
  },
  status: string | null,
  access: AccessChoice
) {
  const { folder, branch, sha } = identity;
  const token = createHmac('sha256', key);
  for (const dir of [folder, identity.source, identity.common]) {
    const id = checkoutIdentity(dir);
    if (!id) throw Error();
    token.update(JSON.stringify(id));
  }
  token.update(JSON.stringify(identity));
  const data = new Map<string, Buffer>();
  const files: CheckoutReview['files'] = [];
  const rows = status?.split('\0').filter(Boolean) ?? [];
  const unavailable = !identity.resume && (status === null || rows.length > maxFiles);
  let skipped = 0;
  let total = 0;
  if (!identity.resume && !unavailable) {
    token.update(JSON.stringify(rows));
    const folded = rows.map((row) => row.slice(3).normalize().toLowerCase());
    for (const [i, row] of rows.entries()) {
      const name = row.slice(3);
      const added = row.startsWith('??') || row.startsWith('A');
      try {
        if (
          !/^(?:\?\?| M|M |MM|A |AM) /.test(row) ||
          folded.indexOf(folded[i]) !== folded.lastIndexOf(folded[i]) ||
          total >= maxBytes
        )
          throw Error();
        const bytes = readEdit(folder, name, access);
        total += bytes.length;
        if (total > maxBytes) throw Error();
        files.push({ name, added, bytes: bytes.length });
        data.set(name, bytes);
        token.update(JSON.stringify([name, bytes.length])).update(bytes);
      } catch {
        skipped++;
      }
    }
  }
  const review: CheckoutReview = {
    branch,
    sha,
    files,
    skipped,
    unavailable,
    token: token.digest('hex')
  };
  const movable = new Set(
    rows.filter((row) => /^(?: M|\?\?) /.test(row)).map((row) => row.slice(3))
  );
  return { review, data, movable };
}

// Only called on a just-created, clean, isolated checkout at the reviewed commit.
// This is synchronous like the existing settings copy. No callbacks may switch
// the checkout between the final identity check and writing the reviewed bytes.
export function bringEdits(
  source: string,
  target: string,
  snapshot: ReturnType<typeof reviewedFiles>,
  selected: string[],
  access: AccessChoice
) {
  for (const file of selected) {
    if (!snapshot.data.get(file)?.equals(readEdit(source, file, access))) throw Error();
  }
  for (const file of selected) {
    const edit = snapshot.review.files.find((f) => f.name === file);
    const data = snapshot.data.get(file);
    if (!edit || !data) throw Error();
    const path = ordinary(target, file, access, true);
    const { fd } = fileHandle(path, true, edit.added);
    try {
      if (!edit.added) ftruncateSync(fd, 0);
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
  }
}

// Only unstaged edits are movable. Don't reset a branch or change the index.
// Claim each verified source file before putting its base version back with
// exclusive creation. A racing edit leaves the claimed file for recovery.
export function moveEdits(
  chat: string,
  source: string,
  target: string,
  snapshot: ReturnType<typeof reviewedFiles>,
  selected: string[],
  access: AccessChoice
) {
  const originals = new Map<string, Buffer>();
  for (const file of selected) {
    if (!snapshot.movable.has(file)) throw Error();
    if (!snapshot.review.files.find((f) => f.name === file)?.added)
      originals.set(file, readEdit(target, file, access));
  }
  bringEdits(source, target, snapshot, selected, access);
  const verified = (file: string) =>
    snapshot.data.get(file)?.equals(readEdit(target, file, access)) &&
    snapshot.data.get(file)?.equals(readEdit(source, file, access));
  if (!selected.every(verified)) throw Error();
  const staging = mkdtempSync(join(source, '.uuli-move-'));
  const set = newId('c');
  for (const [index, file] of selected.entries()) {
    if (!verified(file)) throw Error();
    const path = ordinary(source, file, access, false);
    const original = originals.get(file);
    const info = stat(path);
    if (!info?.isFile() || info.nlink !== 1n) throw Error();
    const held = join(staging, String(index));
    const step = recordStart({
      set,
      chat,
      kind: original ? 'edit' : 'delete',
      path,
      mode: Number(info.mode & 0o777n),
      bytes: original?.length ?? 0,
      before: keepImage(snapshot.data.get(file)!),
      after: original ? keepImage(original) : null
    });
    let done = false;
    try {
      if (!verified(file) || realpathSync(staging) !== staging || stat(held)) throw Error();
      renameSync(path, held);
      const saved = stat(held);
      if (
        !saved ||
        saved.ino !== info.ino ||
        saved.dev !== info.dev ||
        saved.nlink !== 1n ||
        saved.mtimeNs !== info.mtimeNs
      )
        throw Error();
      if (original) {
        ordinary(source, file, access, false);
        writeFileSync(path, original, { flag: 'wx', mode: Number(info.mode & 0o777n) });
        if (!original.equals(readEdit(source, file, access))) throw Error();
      }
      if (
        !snapshot.data.get(file)?.equals(readEdit(target, file, access)) ||
        stat(held)?.ctimeNs !== saved.ctimeNs
      )
        throw Error();
      unlinkSync(held);
      done = true;
    } finally {
      recordDone(step.id, done);
    }
  }
  rmdirSync(staging);
}
