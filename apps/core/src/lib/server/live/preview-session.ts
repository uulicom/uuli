// A result can run a reviewed preview without adopting its checkout as the
// parent chat's work session. Only the preview supervisor knows this lease.
import { randomUUID } from 'node:crypto';
import { effectiveSession } from './mode.ts';
import { remainingFor, SESSION_MS, type Session } from './session.ts';
import type { Worktree } from './worktree.ts';

// A workflow preview has its own capability, never a command grant on the saved session.
const workers = new WeakSet<Session>();
export function workerPreviewSession(source: Session) {
  const session: Session = { ...source, commandsFine: true, connectors: false };
  delete session.preset;
  workers.add(session);
  return session;
}

export function workerPreview(session: Session) {
  return workers.has(session);
}

const leases = new WeakMap<Session, () => Promise<boolean>>();

export function resultSession(chat: string, worktree: Worktree, valid: () => Promise<boolean>) {
  const session: Session = {
    chat,
    worktree,
    id: randomUUID(),
    folder: worktree.folder,
    shown: worktree.folder,
    started: new Date().toISOString(),
    ends: new Date(Date.now() + SESSION_MS).toISOString(),
    checks: [],
    commandsFine: true,
    connectors: false,
    commitsFine: null,
    fetchesFine: null
  };
  leases.set(session, valid);
  return session;
}

export function previewRemaining(session: Session) {
  return leases.has(session)
    ? Math.max(0, Date.parse(session.ends) - Date.now())
    : remainingFor(session);
}

export async function previewSession(session: Session) {
  if (workerPreview(session)) {
    const current = await effectiveSession(session.chat);
    return current?.id === session.id &&
      current.folder === session.folder &&
      current.worktree &&
      current.worktree.folder === session.folder &&
      current.worktree.source === session.worktree?.source &&
      current.worktree.branch === session.worktree?.branch
      ? session
      : null;
  }
  const valid = leases.get(session);
  if (!valid) return effectiveSession(session.chat);
  return previewRemaining(session) && (await valid()) ? session : null;
}

export function resultOnly(session: Session) {
  return leases.has(session);
}
