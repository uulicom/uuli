import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildEndSessionPayload,
  endSessionCopy,
  summarizeEndReview
} from '../src/lib/chats/end-session.ts';
import type { WorkSession } from '../src/lib/chats/work.svelte.ts';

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

test('UI wiring exposes direct End session in dropdown, details footer, and top-layer Confirm modal', () => {
  const root = join(import.meta.dirname, '..');
  const chatWindow = readFileSync(
    join(root, 'src/routes/(app)/chats/[id]/ChatWindow.svelte'),
    'utf8'
  );
  const workSession = readFileSync(join(root, 'src/lib/chats/WorkSession.svelte'), 'utf8');
  const confirm = readFileSync(join(root, 'src/lib/ui/Confirm.svelte'), 'utf8');

  // Direct End session action in chat session dropdown.
  assert.match(chatWindow, /workBar\?\.endSession\(\)/);
  assert.match(chatWindow, /End session/);

  // WorkSession defaults to keep, refreshes with ?ending=1, and renders End session in details footer.
  assert.match(workSession, /let choice = \$state<EndChoiceId>\('keep'\)/);
  assert.match(workSession, /await read\(true\)/);
  assert.match(workSession, /\{#snippet footer\(\)\}[\s\S]*\{@render endSessionButton\(\)\}/);

  // Confirm uses native modal dialog top layer with focus management so sidebar cannot block it.
  assert.match(confirm, /<dialog[\s\S]*role="alertdialog"[\s\S]*aria-modal="true"/);
  assert.match(confirm, /node\.showModal\(\)/);
  assert.match(confirm, /cancel\?\.querySelector\('button'\)/);
});
