import { desktopBoxAvailable } from '../live/desktop-box.ts';
import { available } from '@uuli/platform';
import { record } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Mode, RunEnvelope } from '../workflows/envelope.ts';
import type { ChatSelection } from '../../permits/types.ts';
import { sessionOf, type Session } from './session.ts';
import { matchesWorkerCommand } from './worker-commands.ts';

// A launch decision is auditable in workflow_runs, but never a standing grant
// in sessions.json. Process restart also leaves interrupted workers asking.
export type WorkerPermissions = Pick<
  ChatSelection,
  'autoSave' | 'commands' | 'commandPrefixes' | 'autoCommands' | 'autoPreviews' | 'autoEdits'
> & {
  envelope?: {
    posture: RunEnvelope['posture'];
    project?: string;
    allowLocalPreviews: boolean;
    allowPackageInstalls?: boolean;
    allowDependencySetup?: true;
  };
  parentSession?: { id: string; profile: string };
  generation: string;
  revision: number;
  parent: string;
  folders: string[];
};
type Active = {
  auto: boolean;
  mode: Mode;
  reviewed: WorkerPermissions;
  lifetime: AbortController;
  end: AbortSignal;
  permissions: WorkerPermissions;
  session: Session;
  controller: AbortController;
  signal: AbortSignal;
};
// Vite can evaluate this module again while an assignment is running.
// Keep the grant epoch and revocation counters together for the lifetime
// of this process. Never persist them with the saved session.
const grantKey = Symbol.for('uuli.workerGrants');
const host = globalThis as typeof globalThis & {
  [grantKey]?: {
    generation: string;
    revision: number;
    revoked: Map<string, number>;
    active: Map<string, Active>;
    pending: Map<string, Set<() => void>>;
  };
};
const grants = (host[grantKey] ??= {
  generation: randomUUID(),
  revision: 0,
  revoked: new Map<string, number>(),
  active: new Map<string, Active>(),
  pending: new Map<string, Set<() => void>>()
});
const { revoked, active, pending } = grants;

// Only wake reviews that still belong to this live checkout. Each waiter
// revalidates its own command or exact file proposal against the new scope.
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
    developer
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
    generation: grants.generation,
    revision: grants.revision,
    autoSave,
    commands,
    commandPrefixes,
    ...(developer && autoEdits && { autoEdits: true }),
    ...(developer && autoCommands && { autoCommands: true }),
    ...(developer && autoCommands && autoPreviews === true && { autoPreviews: true })
  };
}

// Issue once on human approval. Reusing the same object keeps queued turns
// subject to revocations that happened after launch.
export function envelopePermissions(
  parent: string,
  folders: string[],
  envelope: RunEnvelope
): WorkerPermissions {
  const project = envelope.project?.path;
  const auto = envelope.posture === 'auto_worktree' && !!project;
  const commands = auto && (available('live-commands') || desktopBoxAvailable());
  return {
    parent,
    folders: [...folders],
    generation: grants.generation,
    revision: grants.revision,
    envelope: {
      posture: envelope.posture,
      project,
      ...(auto && { allowPackageInstalls: envelope.allowPackageInstalls }),
      ...(auto && envelope.allowDependencySetup && { allowDependencySetup: true as const }),
      allowLocalPreviews: envelope.allowLocalPreviews
    },
    autoSave: false,
    commands: false,
    autoEdits: auto,
    autoCommands: commands,
    autoPreviews: commands && envelope.allowLocalPreviews
  };
}

export function workerPermissionsCurrent(p: WorkerPermissions, chat: string) {
  if (p.parentSession) {
    const s = sessionOf(p.parent);
    if (
      !s?.worktree ||
      s.id !== p.parentSession.id ||
      s.worktree.source !== p.envelope?.project ||
      s.preset?.mode !== 'auto' ||
      s.preset.profile !== p.parentSession.profile ||
      !s.preset.commands ||
      !s.preset.edits ||
      (p.envelope.allowDependencySetup && !s.preset.downloads)
    )
      return false;
  }
  return (
    p.generation === grants.generation &&
    [p.parent, chat, ...p.folders].every((key) => (revoked.get(key) ?? 0) <= p.revision)
  );
}

// Also invalidate queued stages and retries. A later launch gets a new revision.
export function revokeWorkerPermissions(keys?: string[]) {
  if (keys) {
    for (const key of keys) revoked.set(key, ++grants.revision);
  } else {
    grants.generation = randomUUID();
    revoked.clear();
  }
  for (const { session, permissions, controller } of active.values())
    if (!workerPermissionsCurrent(permissions, session.chat)) {
      record('chat.workerReview', { outcome: 'revoked' });
      controller.abort();
    }
}

function accepts(session: Session, p: WorkerPermissions, mode: Mode) {
  const tree = session.worktree;
  if (!tree || tree.folder !== session.folder || !workerPermissionsCurrent(p, session.chat))
    return false;
  if (!p.envelope) return true;
  return (
    tree.source === p.envelope.project &&
    isAbsolute(tree.source) &&
    isAbsolute(tree.folder) &&
    tree.folder !== tree.source &&
    tree.branch.startsWith('uuli/') &&
    (mode === 'plan' ||
      (mode === 'ask' && p.envelope.posture !== 'plan') ||
      (mode === 'auto' && p.envelope.posture === 'auto_worktree'))
  );
}

// Each mode has a new cancellation signal, but the same turn lifetime. A
// stale command, preview approval or file check cannot span a mode change.
function install(
  session: Session,
  reviewed: WorkerPermissions,
  mode: Mode,
  lifetime: AbortController,
  end: AbortSignal
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([end, controller.signal]);
  const auto = mode === 'auto';
  const slot: Active = {
    session,
    reviewed,
    mode,
    auto,
    controller,
    signal,
    lifetime,
    end,
    permissions: auto && reviewed.autoEdits ? { ...reviewed, autoSave: true } : reviewed
  };
  const prior = active.get(session.id);
  active.set(session.id, slot);
  prior?.controller.abort();
  pending.get(session.id)?.forEach((wake) => wake());
}

export function activateWorkerPermissions(
  session: Session,
  permissions: WorkerPermissions,
  stop: AbortSignal,
  posture: boolean | Mode = false
) {
  const mode = typeof posture === 'boolean' ? (posture ? 'auto' : 'ask') : posture;
  if (stop.aborted || !accepts(session, permissions, mode)) {
    record('chat.workerReview', { outcome: 'expired' });
    return;
  }
  record('chat.workerReview', { outcome: 'activated' });
  const lifetime = new AbortController();
  const end = AbortSignal.any([stop, lifetime.signal]);
  active.get(session.id)?.lifetime.abort();
  end.addEventListener(
    'abort',
    () => {
      if (active.get(session.id)?.end === end) active.delete(session.id);
    },
    { once: true }
  );
  install(session, permissions, mode, lifetime, end);
  return () => lifetime.abort();
}

export function updateWorkerMode(
  chat: string,
  mode: Mode,
  permissions?: WorkerPermissions
): boolean {
  for (const slot of active.values()) {
    if (slot.session.chat !== chat || !slot.reviewed.envelope) continue;
    const p = permissions ?? slot.reviewed;
    if (
      !p.envelope ||
      slot.signal.aborted ||
      slot.end.aborted ||
      slot.reviewed.parent !== p.parent ||
      !accepts(slot.session, p, mode)
    )
      return false;
    // Loading the same permissions from a newer run snapshot does not change
    // the grant. Steering another worker must not abort a running check.
    if (mode !== slot.mode || !isDeepStrictEqual(p, { ...slot.reviewed, revision: p.revision }))
      install(slot.session, p, mode, slot.lifetime, slot.end);
    else if (slot.reviewed.revision !== p.revision) {
      slot.reviewed = p;
      slot.permissions = slot.auto && p.autoEdits ? { ...p, autoSave: true } : p;
    }
    return true;
  }
  return false;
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
    session.worktree.common === slot.session.worktree?.common &&
    session.worktree.source === slot.session.worktree?.source
  )
    return slot;
}

export function workerMode(session: Session): Mode | undefined {
  if (active.get(session.id)?.reviewed.envelope) return activeWorkerGrant(session)?.mode ?? 'plan';
}

export function autoWorktree(session: Session) {
  const slot = activeWorkerGrant(session);
  return slot?.auto &&
    slot.permissions.autoCommands &&
    slot.permissions.envelope?.posture === 'auto_worktree'
    ? slot.permissions.envelope
    : undefined;
}

export function workerPreviewsAllowed(session: Session) {
  const mode = workerMode(session);
  if (!mode) return true;
  return (
    mode !== 'plan' && activeWorkerGrant(session)?.permissions.envelope?.allowLocalPreviews === true
  );
}

export function workerPreviewSignal(session: Session) {
  const slot = activeWorkerGrant(session);
  if (slot?.auto && slot.permissions.autoCommands && slot.permissions.autoPreviews === true)
    return slot.signal;
}

// Reject direct requests early with an actionable error. The sandbox, not
// shell parsing, limits writes and network access by subprocesses.
export function workerPublishCommand(command: string) {
  return /(?:^|[\s;|&/])(?:git(?:\.exe)?\s+(?:-c\s+\S+\s+|--\S+\s+)*(?:push|commit)|(?:gh|glab|az)(?:\.exe)?\s+(?:pr|mr|repos))(?=$|[\s;|&])/i.test(
    command
  );
}

// A fixture commit is local to one boxed command. Keep the publish check
// for every other operation in the same shell line.
export function workerShellBlocked(session: Session, command: string) {
  const line =
    process.platform === 'darwin' && autoWorktree(session)
      ? command.replace(/\bgit[ \t]+-C[ \t]+"\$TMPDIR\/[a-zA-Z0-9_-]+"[ \t]+commit\b/g, 'fixture')
      : command;
  return workerPublishCommand(line);
}

export function workerCommandSignal(session: Session, command: string) {
  const slot = activeWorkerGrant(session);
  if (
    !slot ||
    slot.mode === 'plan' ||
    (slot.reviewed.envelope && workerShellBlocked(session, command))
  )
    return;
  // The caller only passes local sandbox commands. The signal also enforces
  // the delegated checkout and cancels the command on revocation.
  if (slot.auto && slot.permissions.autoCommands) return slot.signal;
  if (slot.permissions.commands && matchesWorkerCommand(command, slot.permissions.commandPrefixes))
    return slot.signal;
}
