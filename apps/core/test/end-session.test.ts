import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  activeReviewedSession,
  applyEndingReview,
  buildEndSessionPayload,
  endReviewKey,
  endSessionCopy,
  hasEndingReview,
  initialEndReviewState,
  mergeEndingSnapshot,
  mergeWorkView,
  reconcileSessionUpdate,
  summarizeEndReview
} from '../src/lib/chats/end-session.ts';
import {
  handleConfirmKey,
  resolveReturnFocus,
  shouldRestoreFocus,
  type FocusTarget
} from '../src/lib/ui/confirm-focus.ts';
import type { WorkSession, WorkView } from '../src/lib/chats/work.svelte.ts';

function makeSession(overrides: Partial<WorkSession> = {}): WorkSession {
  return {
    id: 'session-1',
    isolated: true,
    folder: '~/Uuli Worktrees/harbor-notes-a1b2c3',
    branch: 'feat/end-session',
    ends: new Date(Date.now() + 60 * 60_000).toISOString(),
    commandsFine: true,
    checks: [],
    commitsFine: null,
    fetchesFine: null,
    fetches: true,
    commands: true,
    files: [],
    review: 'rev-1',
    excluded: 0,
    exclusions: [],
    unavailable: false,
    blocked: false,
    ...overrides
  };
}

test('clean isolated worktree allows keep, trash, and permanent deletion with exact tokens', () => {
  const counts = { staged: 0, unstaged: 0 };
  const session = makeSession({
    cleanup: { token: 'trash-tok', deleteToken: 'del-tok', dirty: false, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });

  const summary = summarizeEndReview(session, false);
  assert.equal(summary.staged, 0);
  assert.equal(summary.unstaged, 0);
  assert.equal(summary.dirty, false);
  assert.equal(summary.unavailable, false);
  assert.equal(summary.cleanupLocked, false);
  assert.equal(summary.lockKind, 'none');
  assert.equal(summary.canTrash, true);
  assert.equal(summary.canDeletePermanently, true);

  assert.deepEqual(buildEndSessionPayload(session, 'keep', false), {
    stop: true,
    session: 'session-1'
  });
  assert.deepEqual(buildEndSessionPayload(session, 'trash', false), {
    stop: true,
    session: 'session-1',
    trash: 'trash-tok'
  });
  assert.deepEqual(buildEndSessionPayload(session, 'permanent', false), {
    stop: true,
    session: 'session-1',
    deletePermanently: 'del-tok'
  });
});

test('unstaged changes warn the user while keeping cleanup choices available', () => {
  const counts = { staged: 0, unstaged: 3 };
  const session = makeSession({
    files: ['a.ts', 'b.ts', 'c.ts'],
    cleanup: { token: 'trash-tok', deleteToken: 'del-tok', dirty: true, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });

  const summary = summarizeEndReview(session, false);
  assert.equal(summary.staged, 0);
  assert.equal(summary.unstaged, 3);
  assert.equal(summary.dirty, true);
  assert.equal(summary.needsReview, true);
  assert.equal(summary.cleanupLocked, false);
  assert.equal(summary.canTrash, true);
  assert.equal(summary.canDeletePermanently, true);
});

test('staged changes lock cleanup and protect index versions even if tokens exist', () => {
  const counts = { staged: 2, unstaged: 1 };
  const reason =
    'Git has staged changes. Keep the files, or save the staged versions in a commit and review again.';
  const session = makeSession({
    cleanup: { counts, reason },
    endReview: { counts, choices: ['keep'] }
  });

  const summary = summarizeEndReview(session, false);
  assert.equal(summary.staged, 2);
  assert.equal(summary.unstaged, 1);
  assert.equal(summary.dirty, true);
  assert.equal(summary.cleanupLocked, true);
  assert.equal(summary.lockKind, 'staged');
  assert.equal(summary.lockReason, reason);
  assert.equal(summary.canTrash, false);
  assert.equal(summary.canDeletePermanently, false);

  assert.deepEqual(buildEndSessionPayload(session, 'keep', false), {
    stop: true,
    session: 'session-1'
  });
  assert.equal(buildEndSessionPayload(session, 'trash', false), null);
  assert.equal(buildEndSessionPayload(session, 'permanent', false), null);

  // Even if stale tokens were somehow still present, staged count blocks cleanup payloads.
  const stale = makeSession({
    cleanup: { token: 'stale-trash', deleteToken: 'stale-del', dirty: true, counts },
    endReview: { counts, choices: ['keep'] }
  });
  assert.equal(summarizeEndReview(stale, false).cleanupLocked, true);
  assert.equal(buildEndSessionPayload(stale, 'trash', false), null);
  assert.equal(buildEndSessionPayload(stale, 'permanent', false), null);
});

test('Git lock with null counts reports unknown counts and actionable git-lock reason', () => {
  const reason =
    'A Git operation holds index.lock. Wait for Git to finish and review again, or keep the files.';
  const session = makeSession({
    cleanup: { reason },
    endReview: { counts: null, choices: ['keep'] }
  });

  const summary = summarizeEndReview(session, false);
  assert.equal(summary.unavailable, true);
  assert.equal(summary.needsReview, true);
  assert.equal(summary.cleanupLocked, true);
  assert.equal(summary.lockKind, 'git-lock');
  assert.equal(summary.lockReason, reason);
  assert.equal(summary.canTrash, false);
  assert.equal(summary.canDeletePermanently, false);
  assert.deepEqual(buildEndSessionPayload(session, 'keep', false), {
    stop: true,
    session: 'session-1'
  });
  assert.equal(buildEndSessionPayload(session, 'trash', false), null);
});

test('active answer locks cleanup while keeping End session available', () => {
  const counts = { staged: 0, unstaged: 0 };
  const session = makeSession({
    cleanup: { token: 'trash-tok', deleteToken: 'del-tok', dirty: false, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });

  const summary = summarizeEndReview(session, true);
  assert.equal(summary.cleanupLocked, true);
  assert.equal(summary.lockKind, 'answering');
  assert.equal(summary.canTrash, false);
  assert.equal(summary.canDeletePermanently, false);
  assert.deepEqual(buildEndSessionPayload(session, 'keep', true), {
    stop: true,
    session: 'session-1'
  });
  assert.equal(buildEndSessionPayload(session, 'trash', true), null);
});

test('non-isolated session shows endReview counts and only allows keeping files', () => {
  const counts = { staged: 1, unstaged: 2 };
  const session = makeSession({
    isolated: false,
    endReview: { counts, choices: ['keep'] }
  });

  const summary = summarizeEndReview(session, false);
  assert.equal(summary.staged, 1);
  assert.equal(summary.unstaged, 2);
  assert.equal(summary.dirty, true);
  assert.equal(summary.cleanupLocked, false);
  assert.equal(summary.canTrash, false);
  assert.equal(summary.canDeletePermanently, false);
  assert.deepEqual(buildEndSessionPayload(session, 'keep', false), {
    stop: true,
    session: 'session-1'
  });
});

test('endSessionCopy marks only permanent deletion as dangerous and uses platform trash word', () => {
  assert.deepEqual(endSessionCopy('keep', true, 'Trash'), {
    title: 'End this work session?',
    confirm: 'End session',
    danger: false
  });
  assert.deepEqual(endSessionCopy('trash', true, 'Recycle Bin'), {
    title: 'End session and move worktree to Recycle Bin?',
    confirm: 'Move to Recycle Bin',
    danger: false
  });
  assert.deepEqual(endSessionCopy('permanent', true, 'Trash'), {
    title: 'Permanently delete this worktree?',
    confirm: 'Delete Permanently',
    danger: true
  });
});

function makeView(session: WorkSession | null): WorkView {
  return { session, offers: [], project: null };
}

test('ending review requires a successful current-session review before opening', () => {
  const counts = { staged: 0, unstaged: 0 };
  const reviewed = makeSession({
    id: 'session-1',
    cleanup: { token: 'trash-1', deleteToken: 'del-1', dirty: false, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });
  const unreviewed = makeSession({ id: 'session-1' });
  const otherSession = makeSession({
    id: 'session-2',
    cleanup: { token: 'trash-2', deleteToken: 'del-2', dirty: false, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });

  // Failed or superseded fetch (null view) must not open the dialog.
  const failed = applyEndingReview(initialEndReviewState(), 'session-1', null, true);
  assert.equal(failed.ok, false);
  assert.equal(failed.state.open, false);
  assert.equal(failed.state.snapshot, null);

  // Non-ending view (missing endReview and cleanup) must not open the dialog.
  assert.equal(hasEndingReview(unreviewed), false);
  const missingReview = applyEndingReview(
    initialEndReviewState(),
    'session-1',
    makeView(unreviewed),
    true
  );
  assert.equal(missingReview.ok, false);
  assert.equal(missingReview.state.open, false);

  // Different session or ended session must not open the dialog.
  const wrongSession = applyEndingReview(
    initialEndReviewState(),
    'session-1',
    makeView(otherSession),
    true
  );
  assert.equal(wrongSession.ok, false);
  assert.equal(wrongSession.state.open, false);
  assert.equal(wrongSession.state.snapshot, null);

  const endedSession = applyEndingReview(
    initialEndReviewState(),
    'session-1',
    makeView(null),
    true
  );
  assert.equal(endedSession.ok, false);
  assert.equal(endedSession.state.open, false);

  // Valid current-session ending review opens with Keep selected.
  const opened = applyEndingReview(initialEndReviewState(), 'session-1', makeView(reviewed), true);
  assert.equal(opened.ok, true);
  assert.equal(opened.state.open, true);
  assert.equal(opened.state.choice, 'keep');
  assert.equal(activeReviewedSession(opened.state, reviewed)?.id, 'session-1');
});

test('background refreshes preserve the reviewed snapshot and choice for the same session', () => {
  const counts = { staged: 0, unstaged: 0 };
  const reviewed = makeSession({
    id: 'session-1',
    cleanup: { token: 'trash-1', deleteToken: 'del-1', dirty: false, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });
  const background = makeSession({
    id: 'session-1',
    ends: new Date(Date.now() + 2 * 60 * 60_000).toISOString()
  });

  // Store-level merge preserves cleanup and endReview across non-ending refreshes.
  const mergedView = mergeWorkView(
    'chat-1',
    makeView(reviewed),
    'chat-1',
    makeView(background),
    false
  );
  assert.deepEqual(mergedView.session?.cleanup, reviewed.cleanup);
  assert.deepEqual(mergedView.session?.endReview, reviewed.endReview);
  assert.equal(mergedView.session?.ends, background.ends);

  // Component-level reconciliation preserves open dialog, snapshot, and destructive choice.
  const opened = applyEndingReview(initialEndReviewState(), 'session-1', makeView(reviewed), true);
  const pickedTrash = { ...opened.state, choice: 'trash' as const };
  const afterBg = reconcileSessionUpdate(pickedTrash, background);
  assert.equal(afterBg.open, true);
  assert.equal(afterBg.choice, 'trash');
  assert.deepEqual(afterBg.snapshot?.cleanup, reviewed.cleanup);
  assert.deepEqual(afterBg.snapshot?.endReview, reviewed.endReview);
  assert.deepEqual(buildEndSessionPayload(afterBg.snapshot!, afterBg.choice, false), {
    stop: true,
    session: 'session-1',
    trash: 'trash-1'
  });

  // Concurrent ending review landing after a background refresh for the same session merges cleanly.
  const mergedEnding = mergeEndingSnapshot(makeView(background), makeView(reviewed));
  assert.ok(mergedEnding?.session);
  assert.deepEqual(mergedEnding.session.cleanup, reviewed.cleanup);
  assert.deepEqual(mergedEnding.session.endReview, reviewed.endReview);
  assert.equal(mergedEnding.session.ends, background.ends);
});

test('session or chat change invalidates the reviewed snapshot and closes the dialog', () => {
  const counts = { staged: 0, unstaged: 0 };
  const session1 = makeSession({
    id: 'session-1',
    cleanup: { token: 'trash-1', deleteToken: 'del-1', dirty: false, counts },
    endReview: { counts, choices: ['keep', 'trash', 'permanent'] }
  });
  const session2 = makeSession({ id: 'session-2' });

  // Store-level merge does not leak snapshot across session or chat changes.
  const changedSession = mergeWorkView(
    'chat-1',
    makeView(session1),
    'chat-1',
    makeView(session2),
    false
  );
  assert.equal(changedSession.session?.cleanup, undefined);
  assert.equal(changedSession.session?.endReview, undefined);

  const changedChat = mergeWorkView(
    'chat-1',
    makeView(session1),
    'chat-2',
    makeView(makeSession({ id: 'session-1' })),
    false
  );
  assert.equal(changedChat.session?.cleanup, undefined);
  assert.equal(changedChat.session?.endReview, undefined);

  // Concurrent ending review for session-1 is discarded if session-2 already landed.
  assert.equal(mergeEndingSnapshot(makeView(session2), makeView(session1)), null);
  assert.equal(mergeEndingSnapshot(makeView(null), makeView(session1)), null);

  // Component-level reconciliation closes dialog and clears snapshot when session changes.
  const opened = applyEndingReview(initialEndReviewState(), 'session-1', makeView(session1), true);
  const pickedPermanent = { ...opened.state, choice: 'permanent' as const };
  assert.equal(activeReviewedSession(pickedPermanent, session2), null);

  const invalidated = reconcileSessionUpdate(pickedPermanent, session2);
  assert.equal(invalidated.open, false);
  assert.equal(invalidated.choice, 'keep');
  assert.equal(invalidated.snapshot, null);
});

test('changing review snapshot resets destructive choices back to keep', () => {
  const cleanCounts = { staged: 0, unstaged: 0 };
  const first = makeSession({
    id: 'session-1',
    cleanup: { token: 'trash-1', deleteToken: 'del-1', dirty: false, counts: cleanCounts },
    endReview: { counts: cleanCounts, choices: ['keep', 'trash', 'permanent'] }
  });
  const rotatedTokens = makeSession({
    id: 'session-1',
    cleanup: { token: 'trash-2', deleteToken: 'del-2', dirty: false, counts: cleanCounts },
    endReview: { counts: cleanCounts, choices: ['keep', 'trash', 'permanent'] }
  });
  const unstagedChanged = makeSession({
    id: 'session-1',
    cleanup: {
      token: 'trash-2',
      deleteToken: 'del-2',
      dirty: true,
      counts: { staged: 0, unstaged: 1 }
    },
    endReview: { counts: { staged: 0, unstaged: 1 }, choices: ['keep', 'trash', 'permanent'] }
  });

  assert.notEqual(endReviewKey(first), endReviewKey(rotatedTokens));
  assert.notEqual(endReviewKey(rotatedTokens), endReviewKey(unstagedChanged));

  const opened = applyEndingReview(initialEndReviewState(), 'session-1', makeView(first), true);
  const pickedPermanent = { ...opened.state, choice: 'permanent' as const };

  // Identical review keeps the selected choice.
  const same = reconcileSessionUpdate(pickedPermanent, first);
  assert.equal(same.choice, 'permanent');

  // Token rotation resets destructive choice to keep even when permanent is still allowed.
  const afterTokenRotation = reconcileSessionUpdate(pickedPermanent, rotatedTokens);
  assert.equal(afterTokenRotation.open, true);
  assert.equal(afterTokenRotation.choice, 'keep');
  assert.deepEqual(afterTokenRotation.snapshot?.cleanup, rotatedTokens.cleanup);

  // Explicit refreshReview with changed counts also resets destructive choice to keep.
  const pickedTrash = { ...afterTokenRotation, choice: 'trash' as const };
  const refreshed = applyEndingReview(pickedTrash, 'session-1', makeView(unstagedChanged), false);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.state.open, true);
  assert.equal(refreshed.state.choice, 'keep');
  assert.deepEqual(refreshed.state.snapshot?.endReview, unstagedChanged.endReview);
});

test('Confirm keyboard Tab and Shift+Tab trap focus inside the modal', () => {
  const focused: string[] = [];
  const makeStop = (name: string): FocusTarget & { name: string } => ({
    name,
    isConnected: true,
    focus() {
      focused.push(name);
    }
  });
  const dialog = { id: 'confirm-dialog' };
  const keepBtn = makeStop('Keep');
  const cancelBtn = makeStop('Cancel');
  const confirmBtn = makeStop('End session');
  const stops = [keepBtn, cancelBtn, confirmBtn];

  // Tab on the last stop wraps to the first stop.
  let prevented = false;
  const tabWrap = handleConfirmKey(
    {
      key: 'Tab',
      shiftKey: false,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    },
    { busy: false, oncancel: () => {}, dialog, activeElement: confirmBtn, stops: () => stops }
  );
  assert.equal(tabWrap, 'trap');
  assert.equal(prevented, true);
  assert.deepEqual(focused, ['Keep']);

  // Shift+Tab on the first stop wraps to the last stop.
  prevented = false;
  const shiftFirst = handleConfirmKey(
    {
      key: 'Tab',
      shiftKey: true,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    },
    { busy: false, oncancel: () => {}, dialog, activeElement: keepBtn, stops: () => stops }
  );
  assert.equal(shiftFirst, 'trap');
  assert.equal(prevented, true);
  assert.deepEqual(focused, ['Keep', 'End session']);

  // Shift+Tab when focus is on the dialog container itself also wraps to the last stop.
  prevented = false;
  const shiftDialog = handleConfirmKey(
    {
      key: 'Tab',
      shiftKey: true,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    },
    { busy: false, oncancel: () => {}, dialog, activeElement: dialog, stops: () => stops }
  );
  assert.equal(shiftDialog, 'trap');
  assert.equal(prevented, true);
  assert.deepEqual(focused, ['Keep', 'End session', 'End session']);

  // Middle stop lets browser advance normally without trapping.
  prevented = false;
  const midTab = handleConfirmKey(
    {
      key: 'Tab',
      shiftKey: false,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    },
    { busy: false, oncancel: () => {}, dialog, activeElement: cancelBtn, stops: () => stops }
  );
  assert.equal(midTab, 'none');
  assert.equal(prevented, false);
});

test('Confirm Escape stops propagation to underlying drawer and respects busy', () => {
  let cancelled = 0;
  let prevented = false;
  let stopped = false;

  const outcome = handleConfirmKey(
    {
      key: 'Escape',
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      }
    },
    {
      busy: false,
      oncancel: () => {
        cancelled += 1;
      },
      dialog: {},
      activeElement: {},
      stops: () => []
    }
  );
  assert.equal(outcome, 'cancel');
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(cancelled, 1);

  // While busy, Escape still prevents/stops default close without cancelling.
  prevented = false;
  stopped = false;
  const busyOutcome = handleConfirmKey(
    {
      key: 'Escape',
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      }
    },
    {
      busy: true,
      oncancel: () => {
        cancelled += 1;
      },
      dialog: {},
      activeElement: {},
      stops: () => []
    }
  );
  assert.equal(busyOutcome, 'cancel');
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(cancelled, 1);
});

test('Confirm restores focus from both Drawer footer and Workspace dropdown entry points', () => {
  const makeTarget = (isConnected: boolean): FocusTarget => ({
    isConnected,
    focus() {}
  });
  const body = makeTarget(true);

  // Entry point 1: Drawer footer End session button was captured before checking disabled it
  // (activeElement blurred to body), so resolveReturnFocus keeps the connected Drawer button.
  const drawerEndButton = makeTarget(true);
  assert.equal(resolveReturnFocus(drawerEndButton, body), drawerEndButton);

  // Entry point 2: Workspace dropdown menu item unmounted when the popover closed
  // (isConnected=false), so resolveReturnFocus falls back to the Workspace dropdown trigger.
  const unmountedMenuItem = makeTarget(false);
  const dropdownTrigger = makeTarget(true);
  assert.equal(resolveReturnFocus(unmountedMenuItem, dropdownTrigger), dropdownTrigger);

  // On unmount, focus restores when still inside Confirm or on body, but not if moved elsewhere.
  const cancelButton = makeTarget(true);
  const reviewWorkbench = makeTarget(true);
  const dialog = {
    contains: (node: unknown) => node === cancelButton
  };
  assert.equal(shouldRestoreFocus(dialog, cancelButton, body), true);
  assert.equal(shouldRestoreFocus(dialog, body, body), true);
  assert.equal(shouldRestoreFocus(dialog, reviewWorkbench, body), false);
});

test('UI wiring exposes direct End session in dropdown, details footer, and top-layer Confirm modal', () => {
  const root = join(import.meta.dirname, '..');
  const chatWindow = readFileSync(
    join(root, 'src/routes/(app)/chats/[id]/ChatWindow.svelte'),
    'utf8'
  );
  const workSession = readFileSync(join(root, 'src/lib/chats/WorkSession.svelte'), 'utf8');
  const confirm = readFileSync(join(root, 'src/lib/ui/Confirm.svelte'), 'utf8');
  const workStore = readFileSync(join(root, 'src/lib/chats/work.svelte.ts'), 'utf8');

  // work.svelte.ts imports Ellis's shared EndReview/Removal types, retains EndChoiceId, and avoids duplicates.
  assert.match(workStore, /import type \{ EndReview, Removal \} from '\.\.\/end-review\.ts';/);
  assert.match(workStore, /export type EndChoiceId = 'keep' \| 'trash' \| 'permanent';/);
  assert.doesNotMatch(workStore, /export type ChangeCounts\b/);
  assert.doesNotMatch(workStore, /export type Removal\b/);
  assert.doesNotMatch(workStore, /export type EndReview\b/);

  // Direct End session action in chat session dropdown.
  assert.match(chatWindow, /workBar\?\.endSession\(\)/);
  assert.match(chatWindow, /End session/);

  // WorkSession uses EndReviewState, requires ending review, and renders End session in details footer.
  assert.match(
    workSession,
    /let reviewState = \$state<EndReviewState>\(initialEndReviewState\(\)\)/
  );
  assert.match(workSession, /await read\(true\)/);
  assert.match(workSession, /\{#snippet footer\(\)\}[\s\S]*\{@render endSessionButton\(\)\}/);

  // Confirm uses native modal dialog top layer with focus management and disables Cancel while busy.
  assert.match(confirm, /<dialog[\s\S]*role="alertdialog"[\s\S]*aria-modal="true"/);
  assert.match(confirm, /node\.showModal\(\)/);
  assert.match(confirm, /cancel\?\.querySelector\('button'\)/);
  assert.match(
    confirm,
    /<Button variant="secondary" disabled=\{busy\} onclick=\{oncancel\}>Cancel<\/Button>/
  );
});
