import type { EndChoiceId, WorkSession } from './work.svelte.ts';

export type LockKind = 'none' | 'staged' | 'answering' | 'git-lock' | 'external';

export interface EndSessionSummary {
  staged: number;
  unstaged: number;
  dirty: boolean;
  unavailable: boolean;
  separateGitReview: boolean;
  needsReview: boolean;
  cleanupLocked: boolean;
  lockKind: LockKind;
  lockReason: string;
  canTrash: boolean;
  canDeletePermanently: boolean;
  orphan: boolean;
}

/**
 * Normalizes End Work Session review state from `session.endReview` (`GET ?ending=1`)
 * and `session.cleanup`. Keep is always available and default; staged changes protect
 * cleanup so index-only versions are never lost.
 */
export function summarizeEndReview(session: WorkSession, answering: boolean): EndSessionSummary {
  const review = session.endReview;
  const cleanup = session.cleanup;
  const counts = review ? review.counts : cleanup?.counts;

  const selectableExclusions = session.exclusions
    .filter((group) => group.selectable)
    .flatMap((group) => group.paths).length;
  const separateGitReview = session.excluded > selectableExclusions;

  const unavailable = review ? counts === null : Boolean(session.unavailable && !counts);
  const staged = Math.max(0, counts?.staged ?? 0);
  const fallbackTotal = session.files.length + session.excluded;
  const unstaged = counts
    ? Math.max(0, counts.unstaged)
    : unavailable
      ? 0
      : Math.max(0, fallbackTotal);
  const orphan = Boolean(cleanup && 'orphan' in cleanup && cleanup.orphan);

  const cleanupDirty = Boolean(cleanup && 'dirty' in cleanup && cleanup.dirty);
  const dirty = staged > 0 || unstaged > 0 || cleanupDirty;
  const needsReview = dirty || unavailable || separateGitReview;

  if (!session.isolated) {
    return {
      staged,
      unstaged,
      dirty,
      unavailable,
      separateGitReview,
      needsReview,
      cleanupLocked: false,
      lockKind: 'none',
      lockReason: '',
      canTrash: false,
      canDeletePermanently: false,
      orphan: false
    };
  }

  const hasTokens = Boolean(cleanup && 'token' in cleanup && cleanup.token && cleanup.deleteToken);
  const rawReason = cleanup && 'reason' in cleanup ? cleanup.reason : '';
  const stagedLocked = staged > 0 || /staged/i.test(rawReason);
  const gitLocked = /\b(index\.lock|HEAD\.lock|locked|unlock)\b/i.test(rawReason);

  if (answering) {
    return {
      staged,
      unstaged,
      dirty,
      unavailable,
      separateGitReview,
      needsReview,
      cleanupLocked: true,
      lockKind: 'answering',
      lockReason: 'Finish or stop the answer before cleaning up this worktree.',
      canTrash: false,
      canDeletePermanently: false,
      orphan
    };
  }

  const choices = review?.choices;
  const canTrash = hasTokens && !stagedLocked && (!choices || choices.includes('trash'));
  const canDeletePermanently =
    hasTokens && !stagedLocked && (!choices || choices.includes('permanent'));
  const cleanupLocked = !canTrash && !canDeletePermanently;

  if (cleanupLocked) {
    const lockReason =
      rawReason ||
      (stagedLocked
        ? 'Git has staged changes. Keep the files, or save the staged versions in a commit and review again.'
        : 'Uuli couldn’t verify this worktree for cleanup.');
    return {
      staged,
      unstaged,
      dirty,
      unavailable,
      separateGitReview,
      needsReview,
      cleanupLocked: true,
      lockKind: stagedLocked ? 'staged' : gitLocked ? 'git-lock' : 'external',
      lockReason,
      canTrash: false,
      canDeletePermanently: false,
      orphan
    };
  }

  return {
    staged,
    unstaged,
    dirty,
    unavailable,
    separateGitReview,
    needsReview,
    cleanupLocked: false,
    lockKind: 'none',
    lockReason: '',
    canTrash,
    canDeletePermanently,
    orphan
  };
}

export function buildEndSessionPayload(
  session: WorkSession,
  choice: EndChoiceId,
  answering: boolean
): Record<string, unknown> | null {
  if (!session.isolated || choice === 'keep') {
    return { stop: true, session: session.id };
  }
  const summary = summarizeEndReview(session, answering);
  const cleanup = session.cleanup;
  if (!cleanup || !('token' in cleanup)) return null;
  if (choice === 'trash') {
    if (!summary.canTrash) return null;
    return { stop: true, session: session.id, trash: cleanup.token };
  }
  if (!summary.canDeletePermanently) return null;
  return { stop: true, session: session.id, deletePermanently: cleanup.deleteToken };
}

export function endSessionCopy(
  choice: EndChoiceId,
  isolated: boolean,
  trashWord: string
): { title: string; confirm: string; danger: boolean } {
  if (!isolated || choice === 'keep') {
    return {
      title: 'End this work session?',
      confirm: 'End session',
      danger: false
    };
  }
  if (choice === 'permanent') {
    return {
      title: 'Permanently delete this worktree?',
      confirm: 'Delete Permanently',
      danger: true
    };
  }
  return {
    title: 'End session and move worktree to ' + trashWord + '?',
    confirm: 'Move to ' + trashWord,
    danger: false
  };
}
