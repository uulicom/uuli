// File review on a click. Only a fresh, complete diff can authorize a revert.
import { lstatSync, readFileSync, constants } from 'node:fs';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Trail } from '../../chats/progress.ts';
import { commandVersion, projectPath, sessionFiles } from './changes.ts';
import { checkout, gitStatus, originalText, selectedDiff } from './commit.ts';
import { effectiveSession } from './mode.ts';
import { applyFile, hashOf, hashNow, steps, undoFile } from './journal.ts';
import { checkWrite } from './write-scope.ts';
import { sessionOf } from './session.ts';

const stale = { error: 'The session or file changed. Review the current changes again.' };
const limit = 64000;

export async function checkoutFile(
  chat: string,
  body: Record<string, unknown>,
  busy: () => boolean,
  summary?: Trail['checkout']
) {
  const session: import('./session.ts').Session | null = await effectiveSession(chat);
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !session?.preset?.native ||
    session.id !== body.session ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode
  )
    return stale;
  const { folder, id } = session;
  const file = body.file;
  if (typeof file !== 'string' || /[\p{C}\uFFFD]/u.test(file) || !projectPath(folder, file))
    return stale;
  const path = join(folder, file);
  const scope = checkWrite(path, access, [{ path: folder, kind: 'code', session: true }]);
  if (!scope.ok || scope.path !== path) return { error: 'Review this file in Git.' };
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && info.nlink !== 1) return stale;
  const grant = session.preset.native;
  const current = () => {
    const active = sessionOf(chat);
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    const permission = active?.preset?.native;
    return (
      active?.id === id &&
      active.folder === folder &&
      !!permission &&
      permission.generation === grant.generation &&
      !!stat?.isDirectory() &&
      stat.dev + ':' + stat.ino === grant.root &&
      projectPath(folder, file)
    );
  };
  if (!current()) return stale;
  const set = 'revert-' + id;
  if (typeof body.undo === 'string') {
    const step = steps().find(
      (s) =>
        s.chat === chat &&
        s.id === body.undo &&
        s.set === set &&
        s.path === path &&
        s.ok &&
        !s.undone
    );
    if (!step || busy()) return stale;
    const result = undoFile(step);
    return result.ok ? { ok: true } : { error: result.message };
  }
  const version = commandVersion(path);
  const review = await sessionFiles(session, 'review');
  const selection = review.select([file], false);
  if (review.unavailable) return stale;
  // A turn may already have committed some files. Show those against its own
  // starting point, keeping the revert action for uncommitted changes only.
  if (body.message !== undefined) {
    if (
      !summary ||
      summary.session !== id ||
      !summary.parent ||
      !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(summary.parent) ||
      !summary.paths.some((line) => line.slice(line.indexOf('  ') + 2) === file) ||
      file === '[private path]' ||
      file.endsWith('…')
    )
      return stale;
  } else if (!selection) return stale;
  const base = summary?.parent ?? review.parent;
  if (!base) return stale;
  const diff = await selectedDiff(folder, base, [file]);
  if (!diff) return stale;
  let patch = diff.patch;
  if (diff.added.has(file) && info) {
    if (info.size > limit)
      return { error: 'This new file is too large to preview. Review it in your editor.' };
    if (!current() || version !== commandVersion(path)) return stale;
    const bytes = readFileSync(path, {
      flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    });
    const text = bytes.toString('utf8');
    patch =
      text.includes('\0') || text.includes('\uFFFD')
        ? 'Binary file'
        : 'New file ' +
          file +
          '\n' +
          text
            .split('\n')
            .map((line) => '+' + line)
            .join('\n');
  }
  const status = (await gitStatus(folder, [file]))?.get(file);
  const canRestore =
    selection &&
    base === review.parent &&
    (status === ' M' || status === ' D' || status === '??') &&
    patch &&
    patch.length <= limit &&
    !patch.includes('Binary file') &&
    !patch.includes('\uFFFD');
  const text = canRestore
    ? status === '??'
      ? null
      : await originalText(folder, base, file, info?.mode ?? 0)
    : undefined;
  const { branch, parent } = await checkout(folder);
  if (
    !current() ||
    parent !== review.parent ||
    version !== commandVersion(path) ||
    (selection && !selection.stillCurrent(branch, parent))
  )
    return stale;
  const before = hashNow(path);
  const token =
    text === undefined
      ? undefined
      : hashOf(JSON.stringify([review.review, file, status, patch, before, text]));
  if (body.revert !== undefined) {
    if (!token || text === undefined || body.revert !== token || busy()) return stale;
    const result = applyFile({
      set,
      chat,
      path,
      kind: text === null ? 'delete' : info ? 'edit' : 'create',
      text,
      expect: before
    });
    return result.ok ? { ok: true, undo: result.step.id } : { error: result.message };
  }
  return {
    patch: patch.slice(0, limit),
    truncated: patch.length > limit,
    token,
    remove: text === null,
    base: base.slice(0, 10)
  };
}
