import { desktopBoxAvailable } from '../live/desktop-box.ts';
import { available } from '@uuli/platform';
import { record } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ChatSelection } from '../../permits/types.ts';
import type { Session } from './session.ts';
import { matchesWorkerCommand } from './worker-commands.ts';

// A launch decision is auditable in workflow_runs, but never a standing grant
// in sessions.json. Process restart also leaves interrupted workers asking.
export type WorkerPermissions = Pick<
  ChatSelection,
  | 'autoSave'
  | 'commands'
  | 'commandPrefixes'
  | 'autoCommands'
  | 'autoPreviews'
  | 'autoEdits'
  | 'starterPackage'
> & {
  generation: string;
  revision: number;
  parent: string;
  folders: string[];
};
let generation = randomUUID();
let revision = 0;
const revoked = new Map<string, number>();
type Active = {
  auto: boolean;
  permissions: WorkerPermissions;
  session: Session;
  controller: AbortController;
  signal: AbortSignal;
};
const active = new Map<string, Active>();

// Only wake reviews that still belong to this live checkout. Each waiter
// revalidates its own command or exact file proposal against the new scope.
const pending = new Map<string, Set<() => void>>();
export function onWorkerGrant(session: Session, wake: () => void) {
  const waiting = pending.get(session.id) ?? new Set<() => void>();
  pending.set(session.id, waiting);
  waiting.add(wake);
  if (activeWorkerGrant(session)) wake();
  return () => {
    waiting.delete(wake);
    if (!waiting.size) pending.delete(session.id);
  };
}

export function reviewWorkerPermissions(
  parent: string,
  folders: string[],
  {
    autoSave,
    commands,
    commandPrefixes,
    autoCommands,
    autoPreviews,
    autoEdits,
    developer,
    starterPackage
  }: ChatSelection,
  reviewed = false
): WorkerPermissions | undefined {
  // Explicit limits keep the worker scoped even when both switches are off.
  const scopedAuto = developer && (autoCommands !== undefined || autoEdits !== undefined);
  if (!available('live-commands') && !desktopBoxAvailable()) {
    commands = false;
    commandPrefixes = undefined;
    autoCommands = false;
  }
  if (!reviewed && !autoSave && !commands && !scopedAuto) return;
  return {
    parent,
    folders,
    generation,
    revision,
    autoSave,
    commands,
    commandPrefixes,
    ...(developer && autoEdits && { autoEdits: true }),
    ...(developer && autoCommands && { autoCommands: true }),
    ...(developer && autoCommands && autoPreviews === true && { autoPreviews: true }),
    ...(developer && (autoSave || autoEdits) && starterPackage && { starterPackage: true })
  };
}

function current(p: WorkerPermissions, chat: string) {
  return (
    p.generation === generation &&
    [p.parent, chat, ...p.folders].every((key) => (revoked.get(key) ?? 0) <= p.revision)
  );
}

// Also invalidate queued stages and retries. A later launch gets a new revision.
export function revokeWorkerPermissions(keys?: string[]) {
  if (keys) {
    for (const key of keys) revoked.set(key, ++revision);
  } else {
    generation = randomUUID();
    revoked.clear();
  }
  for (const { session, permissions, controller } of active.values())
    if (!current(permissions, session.chat)) {
      record('chat.workerReview', { outcome: 'revoked' });
      controller.abort();
    }
}

export function activateWorkerPermissions(
  session: Session,
  permissions: WorkerPermissions,
  stop: AbortSignal,
  auto = false
) {
  const tree = session.worktree;
  if (
    !tree ||
    tree.folder !== session.folder ||
    !current(permissions, session.chat) ||
    stop.aborted
  ) {
    record('chat.workerReview', { outcome: 'expired' });
    return;
  }
  record('chat.workerReview', { outcome: 'activated' });
  const controller = new AbortController();
  const signal = AbortSignal.any([stop, controller.signal]);
  const slot = {
    session,
    permissions: auto && permissions.autoEdits ? { ...permissions, autoSave: true } : permissions,
    controller,
    signal,
    auto
  };
  active.get(session.id)?.controller.abort();
  active.set(session.id, slot);
  signal.addEventListener(
    'abort',
    () => {
      if (active.get(session.id) === slot) active.delete(session.id);
    },
    { once: true }
  );
  pending.get(session.id)?.forEach((wake) => wake());
  return () => controller.abort();
}

// Call only with a freshly rechecked, linked session.
export function activeWorkerGrant(session: Session) {
  const slot = active.get(session.id);
  if (
    slot &&
    !slot.signal.aborted &&
    session.chat === slot.session.chat &&
    session.folder === slot.session.folder &&
    session.worktree?.folder === session.folder &&
    session.worktree.branch === slot.session.worktree?.branch &&
    session.worktree.source === slot.session.worktree?.source
  )
    return slot;
}

export function workerPreviewSignal(session: Session) {
  const slot = activeWorkerGrant(session);
  if (slot?.auto && slot.permissions.autoCommands && slot.permissions.autoPreviews === true)
    return slot.signal;
}

export function workerCommandSignal(session: Session, command: string) {
  const slot = activeWorkerGrant(session);
  // The caller only passes local sandbox commands. The signal also enforces
  // the delegated read-only checkout and cancels the command on revocation.
  if (slot?.auto && slot.permissions.autoCommands) return slot.signal;
  if (slot?.permissions.commands && matchesWorkerCommand(command, slot.permissions.commandPrefixes))
    return slot.signal;
}

const starter = z.strictObject({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,213}$/)
    .optional(),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .optional(),
  private: z.literal(true),
  type: z.literal('module'),
  scripts: z.strictObject({
    test: z.literal('node --test'),
    dev: z.literal('node scripts/dev.mjs').optional()
  })
});

// Match the scripts displayed at launch, both on first write and on integration.
export function approvedStarter(
  grant: WorkerPermissions | undefined,
  chat: string,
  name: string,
  before: string | null,
  text: string | null
) {
  if (
    !grant?.starterPackage ||
    !(grant.autoSave || grant.autoEdits) ||
    !current(grant, chat) ||
    name !== 'package.json' ||
    before !== null ||
    !text ||
    text.length > 2048
  )
    return false;
  try {
    const value = JSON.parse(text);
    // No duplicate keys or alternate spellings hidden by JSON.parse.
    return (
      starter.safeParse(value).success &&
      text.replace(/\s/g, '') === JSON.stringify(value).replace(/\s/g, '')
    );
  } catch {
    return false;
  }
}
