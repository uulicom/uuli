// A result can run a reviewed preview without adopting its checkout as the
// parent chat's work session. Only the preview supervisor knows this lease.
import { randomUUID } from 'node:crypto';
import { effectiveSession } from './mode.ts';
import { remainingFor, SESSION_MS, type Session } from './session.ts';
import type { Worktree } from './worktree.ts';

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
  const valid = leases.get(session);
  if (!valid) return effectiveSession(session.chat);
  return previewRemaining(session) && (await valid()) ? session : null;
}

export function resultOnly(session: Session) {
  return leases.has(session);
}
