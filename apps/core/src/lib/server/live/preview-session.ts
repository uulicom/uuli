// A result can run a reviewed preview without adopting its checkout as the
// parent chat's work session. Only the preview supervisor knows this lease.
import { randomUUID } from 'node:crypto';
import { effectiveSession } from './mode.ts';
import { remainingFor, SESSION_MS, type Session } from './session.ts';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { ChatChoice } from '../../chats/models.ts';
import { chatChoiceKey, idOf } from '../chat-models.ts';
import { projectKey, developerFolder } from '../folder-defaults.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { selectionKey, switching } from '../hosts/selection.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { checkoutIdentity, matchesCheckoutIdentity } from './checkout-identity.ts';
import { addable } from './write-scope.ts';
import { titlesOnlyAt } from './scope.ts';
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
  return leases.has(session) || projectPreview(session)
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
  const direct = projects.get(session);
  if (direct)
    return current.get(session.chat) === session &&
      previewRemaining(session) &&
      (await direct.valid())
      ? session
      : null;
  const valid = leases.get(session);
  if (!valid) return effectiveSession(session.chat);
  return previewRemaining(session) && (await valid()) ? session : null;
}

export function resultOnly(session: Session) {
  return leases.has(session);
}

// The supervisor owns this capability separately from editing sessions. Never
// persist it or install it in sessionOf, even when the chat later starts work.
const current = new Map<string, Session>();
const projects = new WeakMap<Session, { profile: string; valid: () => Promise<boolean> }>();
export function projectPreview(session: Session) {
  return projects.has(session);
}
export async function projectDeveloper(session: Session) {
  const scope = projects.get(session);
  return scope && (await developerFolder(session.chat, scope.profile, session.folder))?.saved;
}
export async function ownsProjectPreview(chat: string, id: string) {
  const s = current.get(chat);
  return s?.id === id && !!(await previewSession(s));
}
export async function stopProjectPreviews(ids: readonly string[]) {
  for (const chat of ids) {
    const s = current.get(chat);
    if (!s) continue;
    current.delete(chat);
    await (await import('./dev-server.ts')).stopPreview(s.id);
  }
}
export async function linkedPreview(chat: string, agent: AgentChoice) {
  const profile = idOf(agent);
  const mem = await memory();
  const resolve = async () => {
    const access = await mem.getSetting<AccessChoice>('access');
    const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
    const project = await mem.getSetting<string>(projectKey(chat));
    if (
      !project ||
      !access?.agent ||
      !access.liveReads ||
      !access.liveWrites ||
      access.privateMode ||
      switching.has(chat) ||
      (await mem.getSetting(selectionKey(chat))) ||
      (choice?.profile ?? idOf(access.agent)) !== profile ||
      choice?.mode === 'plan' ||
      (choice?.mode === 'auto' && choice.autoProject !== project) ||
      !(await fullTextAllowed(access, agent))
    )
      return;
    const root = addable(project, access);
    if (!root.ok || root.kind !== 'code' || titlesOnlyAt(root.path, access)) return;
    const { rows } = await mem.db.query<{
      id: string;
      title_private: boolean | null;
      folder_id: string | null;
    }>('select id,title_private,folder_id from chats where id=$1 and archived_at is null', [chat]);
    if (rows.length && !(await markedPrivate(rows, mem.db)).size)
      return { ...root, folder: rows[0].folder_id };
  };
  const root = await resolve();
  if (!root) return;
  const old = current.get(chat);
  if (old) {
    if (projects.get(old)?.profile === profile && (await previewSession(old))) return old;
    await stopProjectPreviews([chat]);
  }
  const identity = checkoutIdentity(root.path);
  if (!identity || current.has(chat)) return;
  const session: Session = {
    chat,
    id: randomUUID(),
    folder: root.path,
    shown: root.shown,
    started: new Date().toISOString(),
    ends: new Date(Date.now() + SESSION_MS).toISOString(),
    checks: [],
    commandsFine: false,
    connectors: false,
    commitsFine: null,
    fetchesFine: null
  };
  projects.set(session, {
    profile,
    valid: async () => {
      const live = await resolve();
      return (
        live?.path === root.path &&
        live.folder === root.folder &&
        matchesCheckoutIdentity(root.path, identity)
      );
    }
  });
  current.set(chat, session);
  setTimeout(() => {
    if (current.get(chat) === session) void stopProjectPreviews([chat]).catch(() => {});
  }, SESSION_MS).unref();
  return session;
}
export async function previewRevision(session: Session) {
  if (session.worktree) return (await import('./worktree.ts')).previewHead(session.worktree);
  if (!projectPreview(session) || !(await previewSession(session))) return;
  const { parent } = await (await import('./commit.ts')).checkout(session.folder);
  return /^[a-f0-9]{40}$/.test(parent) ? parent : undefined;
}
export async function previewClean(session: Session) {
  if (session.worktree) return (await import('./worktree.ts')).cleanPreview(session.worktree);
  return (
    projectPreview(session) &&
    !!(await previewSession(session)) &&
    (await (await import('./commit.ts')).gitStatus(session.folder))?.size === 0
  );
}
