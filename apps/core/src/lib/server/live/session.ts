import { cancelWorkRequest } from './work-wait.ts';
import type { PreviewPurpose } from '../../chats/checkout.ts';
// A work session: the user's yes, given in a chat, for Uuli to work in one repo for that chat for
// 8 hours per temporary approval or until the developer grant ends. Changes then apply as they are made, each with Undo, and the AI may run the repo's
// named checks and shell commands in the box. The yes adds the folder for writing for that chat
// only. A commit needs the user's click, or a `commit` call whose `because` the consent gate finds
// in what they typed that turn; nothing here reads what their words mean.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { faster, type ChatMode } from '../../chats/models.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { checkoutIdentity, matchesCheckoutIdentity } from './checkout-identity.ts';
import { developerIdentityMatches } from '../folder-defaults.ts';
import { readHome } from '../homes.ts';
import { linked, linkedCheckout, type Worktree } from './worktree.ts';
import { findChecks } from './checks.ts';
import { changesDir, newId } from './journal.ts';
import { inside, shown } from './scope.ts';
import { addable, ADD_REFUSED } from './write-scope.ts';

import {
  activeWorkerGrant,
  workerCommandSignal,
  revokeWorkerPermissions
} from './worker-grants.ts';
import { onSessionChange, sessionChanged } from './session-events.ts';

/** Temporary sessions expire. A persistent grant rechecks at each renewal boundary. */
export const SESSION_MS = 8 * 60 * 60_000;

export interface Session {
  id: string;
  chat: string;
  /** The repo, as a real path, and as the user would write it. */
  folder: string;
  shown: string;
  started: string;
  ends: string;
  stopped?: string;
  runningPreviews?: { configuration: string; folder: string }[];
  developerSession?: { identity: string; path: string[]; generation?: string };
  worktree?: Worktree;
  directDeveloper?: { identity: string; path: string[] };
  /** The checks as they read when the user said yes: a check whose command changed needs a new one. */
  checks: { name: string; command: string; pin: string }[];
  /** A standing yes for commits in this session, as a click set it; null until then, or after they took it back. */
  commitsFine: string | null;
  /** Checks and commands need a separate yes, bound to this session id. */
  commandsFine?: boolean;
  connectors?: boolean;
  /** Reviewed boxed CLI bindings only. Never grants native tools or shell access. */
  cli?: { developer: string; folders: string[]; connections: string[] };
  preset?: {
    profile: string;
    mode: ChatMode;
    edits: boolean;
    commands: boolean;
    downloads: boolean;
    native?:
      | false
      | {
          root: string;
          generation?: string;
          connections: string[];
          developer?: string;
          folders?: string[];
        };
  };
  fileSaving?: 'auto' | 'review';
  /**
   * When the user allowed package downloads in this session (the "Allow downloads" click); null or
   * absent until then.
   * docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
   */
  fetchesFine?: string | null;
}

const file = () => join(changesDir(), 'sessions.json');

function readSessions(): Session[] {
  return JSON.parse(readFileSync(file(), 'utf8')) as Session[];
}

function all(): Session[] {
  try {
    return readSessions();
  } catch {
    return [];
  }
}

function save(list: Session[]): void {
  mkdirSync(changesDir(), { recursive: true, mode: 0o700 });
  // Ended sessions older than a day are dropped; the journal keeps what they changed.
  const day = Date.now() - 86_400_000;
  writeFileSync(
    file(),
    JSON.stringify(list.filter((s) => persistent(s) || Date.parse(s.stopped ?? s.ends) > day)),
    {
      mode: 0o600
    }
  );
  sessionChanged();
}

export const persistent = (s: Session) => !!s.developerSession && !s.stopped;
const live = (s: Session, now: number) => persistent(s) || (!s.stopped && Date.parse(s.ends) > now);

// A Finder move is asynchronous. Keep this checkout out of new grants until it finishes.
const closing = new Map<string, string>();
// A broken checkout can make sessionOf return null while its session is still live.
export function canRecoverTerminal(chat: string) {
  if (closing.has(chat)) return false;
  try {
    const sessions = readSessions();
    return !sessions.some((s) => s.chat === chat && live(s, Date.now()));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

// Old builds kept just the last checkout in settings. While their session records
// survive, we can also identify earlier checkouts without guessing from a path.
export function recentTrees(chats: Set<string>) {
  return all().filter((s) => s.worktree && chats.has(s.chat));
}

export type Checkout = { chat: string; folder: string; id: string | null; worktree?: Worktree };
// A missing repository invalidates sessionOf, but its grant must still be revoked.
export function checkoutLocks(folder: string, chats: ReadonlySet<string>) {
  return all()
    .filter(
      (s) =>
        chats.has(s.chat) &&
        s.folder === folder &&
        s.worktree?.folder === folder &&
        live(s, Date.now())
    )
    .map(({ chat, id }) => ({ chat, id }))
    .sort((a, b) => a.chat.localeCompare(b.chat));
}

export function sharedCheckout(s: Checkout, ignoreChats?: ReadonlySet<string>) {
  return !!sharingSession(s, ignoreChats);
}
export function sharingSession(s: Checkout, ignoreChats?: ReadonlySet<string>) {
  return all().find(
    (other) =>
      other.id !== s.id &&
      !(
        ignoreChats?.has(other.chat) &&
        other.folder === s.folder &&
        other.worktree?.folder === s.folder
      ) &&
      live(other, Date.now()) &&
      (inside(s.folder, other.folder) ||
        (other.worktree && inside(s.folder, other.worktree.source)))
  );
}
export function reserveCheckout(s: Checkout, ignoreChats?: ReadonlySet<string>) {
  const chats = new Set([s.chat, ...(ignoreChats ?? [])]);
  if (
    [...chats].some((chat) => closing.has(chat)) ||
    [...closing.values()].includes(s.folder) ||
    (s.id !== null && sessionOf(s.chat)?.id !== s.id) ||
    sharedCheckout(s, ignoreChats)
  )
    return null;
  for (const chat of chats) closing.set(chat, s.folder);
  return () => {
    for (const chat of chats) closing.delete(chat);
  };
}

/** The chat's work session now, or null. */
export function sessionOf(chat: string, now = Date.now()): Session | null {
  const sessions = all();
  const session = sessions.find((s) => s.chat === chat && live(s, now));
  const native = session?.preset?.native;
  if (session && native && native.root) {
    const stable = checkoutIdentity(session.folder, native.root);
    if (stable && stable !== native.root) {
      native.root = stable;
      save(sessions);
    }
  }
  if (session && closing.get(chat) === session.folder) return null;
  if (session?.worktree && session.preset?.native) {
    // Only the active native session follows branch switches. Keep the saved
    // worktree and its cleanup authority bound to the branch Uuli created.
    const checkout = linkedCheckout(session.worktree);
    if (!checkout || session.folder !== session.worktree.folder) return null;
    if (checkout.branch) session.worktree.branch = checkout.branch;
    return session;
  }
  if (
    session?.worktree &&
    (session.folder !== session.worktree.folder || !linked(session.worktree))
  )
    return null;
  const direct = session?.directDeveloper;
  if (
    session &&
    direct &&
    !developerIdentityMatches(direct.identity, direct.path.at(-1)!, session.folder, undefined, true)
  )
    return null;
  return session ?? null;
}

/**
 * Starts a work session in `folder` for `chat`, on the user's click. A repo or a trusted direct project,
 * never the home folder, Library, a dot-folder or Uuli's data. A chat has one session at a time:
 * a new one ends the old.
 */
export function startSession(
  chat: string,
  folder: string,
  access: Pick<AccessChoice, 'folders'> | null,
  now = Date.now(),
  worktree?: Worktree,
  connectors = true,
  directDeveloper?: Session['directDeveloper']
): { ok: true; session: Session } | { ok: false; message: string } {
  const a = addable(folder, access);
  if (!a.ok) return { ok: false, message: ADD_REFUSED[a.why] };
  if (
    directDeveloper &&
    (worktree ||
      !directDeveloper.identity ||
      !developerIdentityMatches(
        directDeveloper.identity,
        directDeveloper.path.at(-1)!,
        a.path,
        undefined,
        true
      ))
  )
    return { ok: false, message: 'Review this folder in Folder Settings.' };
  if (a.kind !== 'code' && !directDeveloper)
    return {
      ok: false,
      message:
        'A work session is for a code folder (one with git). In an everyday folder Uuli asks for approval before making changes outside the scope of your request.'
    };
  if (
    closing.has(chat) ||
    [...closing.values()].some(
      (root) => inside(root, a.path) || (worktree && inside(root, worktree.source))
    )
  )
    return { ok: false, message: 'Wait for worktree cleanup to finish.' };
  const sessions = all();
  const previous = sessions.findLast((s) => s.chat === chat);
  const list = sessions.map((s) =>
    s.chat === chat && live(s, now) ? { ...s, stopped: new Date(now).toISOString() } : s
  );
  const session: Session = {
    id: newId('w'),
    connectors,
    chat,
    folder: a.path,
    ...(worktree ? { worktree } : {}),
    ...(directDeveloper ? { directDeveloper, developerSession: directDeveloper } : {}),
    shown: shown(a.path, readHome()),
    started: new Date(now).toISOString(),
    ends: new Date(now + SESSION_MS).toISOString(),
    checks: findChecks(a.path).map((c) => ({ name: c.name, command: c.command, pin: c.pin })),
    commitsFine: null,
    fetchesFine: null
  };
  // A timed-out Auto session can return to its exact isolated checkout.
  // Preserve the existing team grant without minting or extending one.
  const sameExpiredAuto =
    previous?.preset?.mode === 'auto' &&
    !previous.stopped &&
    !persistent(previous) &&
    Date.parse(previous.ends) <= now &&
    worktree?.identity &&
    previous.worktree?.identity?.folder === worktree.identity.folder &&
    previous.worktree.identity.common === worktree.identity.common &&
    previous.worktree.common === worktree.common &&
    linked(worktree);
  // Returning to the same closed checkout still requires the original team grant.
  // Replacing a live session or changing checkouts invalidates that grant.
  if (
    previous &&
    ((!previous.stopped && !sameExpiredAuto) ||
      !worktree ||
      previous.folder !== a.path ||
      previous.worktree?.branch !== worktree.branch ||
      previous.worktree.source !== worktree.source)
  )
    revokeWorkerPermissions([chat]);
  save([...list, session]);
  return { ok: true, session };
}

// Only the current deadline can be renewed. A delayed click cannot reopen a stopped session.
export function renewSession(chat: string, id: string, ends: string, now = Date.now()) {
  const s = sessionOf(chat, now);
  const next = now + SESSION_MS;
  if (!s || persistent(s) || s.id !== id || s.ends !== ends || next <= Date.parse(ends))
    return false;
  const list = all();
  const current = list.find(
    (row) => row.chat === chat && row.id === id && row.ends === ends && live(row, now)
  );
  if (!current) return false;
  current.ends = new Date(next).toISOString();
  save(list);
  return true;
}

// Running jobs check the live grant again at the old deadline, including after a renewal.
export function remainingFor(s: Pick<Session, 'chat' | 'id' | 'folder'>) {
  const current = sessionOf(s.chat);
  return current?.id === s.id && current.folder === s.folder
    ? persistent(current)
      ? SESSION_MS
      : Math.max(0, Math.min(SESSION_MS, Date.parse(current.ends) - Date.now()))
    : 0;
}
export function sessionDeadline({ chat, id, folder }: Session) {
  const controller = new AbortController();
  function check() {
    const left = remainingFor({ chat, id, folder });
    if (!left) controller.abort();
    else setTimeout(check, left).unref();
  }
  check();
  return controller.signal;
}

// The runner has released this turn's grant. Close only its session, leaving
// the reviewed team scope subject to all existing and future revocations.
export function finishWorkerSession(chat: string, id: string) {
  const sessions = all();
  const current = sessions.find((s) => s.chat === chat && s.id === id && s.worktree);
  if (!current || !live(current, Date.now()) || activeWorkerGrant(current)) return;
  deferred.delete(chat);
  current.stopped = new Date().toISOString();
  save(sessions);
}

/** Ends the chat's session now. */
export function stopSession(chat: string, now = Date.now()): boolean {
  return stopSessions(new Set([chat]), now).length > 0;
}

// One journal update for a whole selection, even if a checkout has gone missing.
export function stopSessions(chats: ReadonlySet<string>, now = Date.now()) {
  return closeSessions(chats, now, 'stop');
}

// Startup cleanup ends stale sessions without recording a user revocation.
// The original grant still has to pass the generation and scope checks.
export function finishOrphanedSessions(chats: ReadonlySet<string>) {
  if (chats.size) closeSessions(chats, Date.now(), 'restart');
}

function closeSessions(chats: ReadonlySet<string>, now: number, reason: 'stop' | 'restart') {
  const stopped: string[] = [];
  const sessions = all().map((s) => {
    if (reason === 'restart' && activeWorkerGrant(s)) return s;
    if (!chats.has(s.chat) || !live(s, now)) return s;
    deferred.delete(s.chat);
    stopped.push(s.id);
    return { ...s, stopped: new Date(now).toISOString() };
  });
  if (stopped.length) {
    if (reason === 'stop') revokeWorkerPermissions([...chats]);
    save(sessions);
  }
  return stopped;
}

export function setSessionConnectors(chat: string, id: string, connectors: boolean) {
  if (sessionOf(chat)?.id !== id) return false;
  const sessions = all();
  const current = sessions.find((s) => s.chat === chat && s.id === id && live(s, Date.now()));
  if (!current) return false;
  if (!connectors && current.preset) delete current.preset.native;
  if (!connectors) delete current.cli;
  current.connectors = connectors;
  save(sessions);
  return true;
}

export function sessionAllowsTools(chat: string, id?: string) {
  const active = sessionOf(chat);
  return active?.id === id && active?.connectors !== false;
}

export function addNativeConnection(chat: string, id: string, root: string, key: string) {
  const list = all();
  const session = list.find(
    (s) => s.chat === chat && s.id === id && s.connectors !== false && live(s, Date.now())
  );
  const grant = session?.preset?.native;
  if (
    !session ||
    !grant ||
    !matchesCheckoutIdentity(session.folder, grant.root) ||
    !matchesCheckoutIdentity(session.folder, root) ||
    grant.connections.includes(key)
  )
    return false;
  grant.connections.push(key);
  save(list);
  return true;
}
export function addSessionCli(
  snapshot: Session,
  developer: string,
  folders: string[],
  key: string
) {
  const list = all();
  const s = list.find(
    (s) =>
      s.chat === snapshot.chat &&
      s.id === snapshot.id &&
      s.folder === snapshot.folder &&
      s.connectors !== false &&
      live(s, Date.now())
  );
  if (!s) return false;
  if (s.cli?.developer !== developer) s.cli = { developer, folders, connections: [] };
  if (!s.cli.connections.includes(key)) s.cli.connections.push(key);
  save(list);
  return true;
}

export function clearCheckoutAccess(snapshot: Session) {
  const sessions = all();
  const current = sessions.find((s) => s.chat === snapshot.chat && s.id === snapshot.id);
  if (current?.preset?.native || current?.cli) {
    if (current.preset) delete current.preset.native;
    delete current.cli;
    save(sessions);
  }
}

function revokeMatching(match: (s: Session, identity: string, path: string[]) => boolean) {
  const sessions = all();
  let changed = false;
  for (const s of sessions) {
    if (s.cli && match(s, s.cli.developer, s.cli.folders)) {
      delete s.cli;
      changed = true;
    }
    const grant = s.preset?.native || undefined;
    const scope = s.developerSession ?? s.directDeveloper;
    const identity = scope?.identity ?? grant?.developer;
    if (!identity || !match(s, identity, scope?.path ?? grant?.folders ?? [])) continue;
    if (scope && !s.stopped) s.stopped = new Date().toISOString();
    delete s.developerSession;
    if (s.preset) delete s.preset.native;
    changed = true;
  }
  if (changed) save(sessions);
}
// The folder and project are part of the verified old hash. Keep existing
// sessions bound to that approval when the folder record is upgraded.
export function upgradeDeveloper(previous: string, stable: string) {
  const sessions = all();
  let changed = false;
  for (const s of sessions) {
    if (s.stopped) continue;
    for (const scope of [s.directDeveloper, s.developerSession]) {
      if (scope?.identity === previous) {
        scope.identity = stable;
        changed = true;
      }
    }
    for (const grant of [s.preset?.native, s.cli]) {
      if (grant && grant.developer === previous) {
        grant.developer = stable;
        changed = true;
        if ('root' in grant) grant.root = checkoutIdentity(s.folder, grant.root) || grant.root;
      }
    }
  }
  if (changed) save(sessions);
}
export function revokeDeveloper(identity: string) {
  revokeMatching((_, key) => key === identity);
}
export function revokeInherited(folder: string) {
  revokeMatching((_, _key, path) => path.at(-1) !== folder && path.includes(folder));
}
export function revokeMoved(chats: string[], folders: string[] = []) {
  revokeWorkerPermissions([...chats, ...folders]);
  revokeMatching((s, _, path) => chats.includes(s.chat) || path.some((id) => folders.includes(id)));
}

// A read session can carry a provider conversation across mode changes.
// It never sets command, edit or connection permissions.
export function rememberDeveloperSession(
  snapshot: Session,
  scope: NonNullable<Session['developerSession']>
) {
  const sessions = all();
  const current = sessions.find((s) => s.id === snapshot.id && s.chat === snapshot.chat);
  if (
    !current ||
    current.folder !== snapshot.folder ||
    sessionOf(snapshot.chat)?.id !== snapshot.id ||
    current.preset ||
    current.connectors !== snapshot.connectors
  )
    return false;
  current.developerSession = scope;
  save(sessions);
  return true;
}

export function setNativeWork(snapshot: Session, choice: NonNullable<Session['preset']>['native']) {
  const list = all();
  const current = list.find(
    (s) => s.chat === snapshot.chat && s.id === snapshot.id && live(s, Date.now())
  );
  if (
    !current ||
    current.folder !== snapshot.folder ||
    (current.connectors === false &&
      choice &&
      (!choice.developer || choice.connections.length > 0)) ||
    !current.preset?.commands ||
    !current.preset.edits ||
    current.preset.mode !== 'auto' ||
    current.preset.profile !== snapshot.preset?.profile ||
    current.preset.native !== undefined
  )
    return false;
  current.preset.native = choice;
  if (choice && choice.developer && choice.folders?.length)
    current.developerSession = {
      identity: choice.developer,
      path: choice.folders,
      generation: choice.generation
    };
  save(list);
  return true;
}

// Carry only folder-approved access. Session-only connections and native approvals
// belong to the previous profile. Preserve explicit restrictions and refusals.
export function switchDeveloperProfile(
  snapshot: Session,
  profile: string,
  grant: { identity: string; connections: string[] }
) {
  const sessions = all();
  const current = sessions.find((s) => s.id === snapshot.id && s.chat === snapshot.chat);
  const preset = current?.preset;
  if (
    !preset ||
    preset.mode !== 'auto' ||
    preset.profile !== snapshot.preset?.profile ||
    sessionOf(snapshot.chat)?.id !== snapshot.id
  )
    return false;
  preset.profile = profile;
  if (preset.native) {
    if (preset.native.developer !== grant.identity) delete preset.native;
    else
      preset.native.connections = preset.native.connections.filter((key) =>
        grant.connections.includes(key)
      );
  }
  save(sessions);
  return true;
}

// Mode shortcuts apply only to the reviewed checkout and login. Keep manual grants separate.
export function setPreset(
  chat: string,
  id: string,
  profile: string,
  mode?: ChatMode,
  downloads = false,
  edits = true,
  commands = mode !== 'edits'
) {
  const sessions = all();
  const s = sessions.find((s) => s.chat === chat && s.id === id && live(s, Date.now()));
  if (!s || sessionOf(chat)?.id !== id) return false;
  delete s.cli;
  if (faster(mode) && mode)
    s.preset = {
      profile,
      mode,
      edits,
      commands,
      downloads: mode === 'auto' && commands && downloads
    };
  else delete s.preset;
  save(sessions);
  return true;
}

// Ask has no preset. Remember its login on the turn snapshot only, never on disk.
const turnProfiles = new WeakMap<Session, string>();
export function forMode(s: Session | null, mode?: ChatMode, profile?: string) {
  if (!s) return null;
  const { preset, ...base } = s;
  if (!preset || preset.mode !== mode || preset.profile !== profile) {
    if (profile && !preset) turnProfiles.set(base, profile);
    return base;
  }
  return {
    ...s,
    ...(preset.edits ? { fileSaving: 'auto' as const } : {}),
    ...(preset.commands ? { commandsFine: true } : {}),
    ...(preset.downloads ? { fetchesFine: s.started } : {})
  };
}

export function recheckSession(chat: string, snapshot?: Session | null) {
  const current = sessionOf(chat);
  if (!current || current.id !== snapshot?.id) return current;
  const profile = snapshot.preset?.profile ?? turnProfiles.get(snapshot);
  return forMode(current, current.preset?.mode, profile);
}

// Launch restrictions take precedence over a role's default mode. Leave
// only review access on disk, so cleanup, a crash or revocation fails closed.
export function restrictWorkerSession(chat: string, id: string) {
  const sessions = all();
  const current = sessions.find((s) => s.chat === chat && s.id === id && s.worktree);
  if (!current || sessionOf(chat)?.id !== id) return false;
  delete current.preset;
  delete current.cli;
  current.fileSaving = 'review';
  current.commandsFine = false;
  current.fetchesFine = null;
  current.commitsFine = null;
  save(sessions);
  return true;
}

// Always recheck the live session even for an earlier provider snapshot.
export function delegatedSavingAllowed(session: Session) {
  return (
    !!activeWorkerGrant(session)?.permissions.autoSave && sessionOf(session.chat)?.id === session.id
  );
}
export function delegatedCommandAllowed(session: Session, command: string) {
  return !!workerCommandSignal(session, command) && sessionOf(session.chat)?.id === session.id;
}

export function setSessionSaving(
  chat: string,
  id: string,
  mode: 'auto' | 'review' | 'default'
): boolean {
  if (sessionOf(chat)?.id !== id) return false;
  const sessions = all();
  const current = sessions.find((s) => s.chat === chat && s.id === id && live(s, Date.now()));
  if (!current) return false;
  if (current.preset) {
    delete current.preset.native;
    current.preset.edits = false;
  }
  if (mode !== 'auto' && activeWorkerGrant(current)) revokeWorkerPermissions([chat]);
  if (mode === 'default') delete current.fileSaving;
  else current.fileSaving = mode;
  save(sessions);
  return true;
}

export function setCommandsFine(
  chat: string,
  id: string,
  fine: boolean,
  now = Date.now()
): boolean {
  let changed = false;
  save(
    all().map((s) => {
      if (s.chat !== chat || s.id !== id || !live(s, now)) return s;
      changed = true;
      if (s.preset) {
        delete s.preset.native;
        s.preset.commands = false;
        if (!fine) s.preset.downloads = false;
      }
      if (!fine) {
        delete s.cli;
        revokeWorkerPermissions([chat]);
      }
      return { ...s, commandsFine: fine, ...(!fine ? { fetchesFine: null } : {}) };
    })
  );
  return changed;
}

/** Keeps or takes back the standing yes for commits in the chat's session. */
export function setCommitsFine(chat: string, fine: boolean, now = Date.now()): Session | null {
  let out: Session | null = null;
  save(
    all().map((s) => {
      if (s.chat !== chat || !live(s, now)) return s;
      out = { ...s, commitsFine: fine ? new Date(now).toISOString() : null };
      return out;
    })
  );
  return out;
}

/** Keeps or takes back the user's yes for package downloads in the chat's session. */
export function setFetchesFine(chat: string, fine: boolean, now = Date.now()): Session | null {
  let out: Session | null = null;
  save(
    all().map((s) => {
      if (s.chat !== chat || !live(s, now)) return s;
      if (s.preset) s.preset.downloads = false;
      out = { ...s, fetchesFine: fine ? new Date(now).toISOString() : null };
      return out;
    })
  );
  return out;
}

/** Whether the session's folder still exists, for a card that would otherwise point nowhere. */
export const sessionFolderThere = (s: Session): boolean => existsSync(s.folder);

/** Repos a chat's AI tried to change this run, offered on a card for a work session. */
type Offer = { purpose?: PreviewPurpose; answerId?: string };
const offers = new Map<string, Map<string, Offer>>();

/** Offers the user a work session in `folder` for `chat`; the card shows it, the click decides. */
export function offer(
  chat: string,
  folder: string,
  purpose?: PreviewPurpose,
  answerId?: string
): void {
  const s = offers.get(chat) ?? new Map<string, Offer>();
  const previous = s.get(folder);
  const earlier = previous?.answerId === answerId ? previous?.purpose : undefined;
  s.set(folder, { purpose: earlier === 'checkout-pr' ? earlier : (purpose ?? earlier), answerId });
  offers.set(chat, s);
}

/** The repos offered in a chat, as real paths. */
export const offersOf = (chat: string): string[] => [...(offers.get(chat)?.keys() ?? [])];

export const purposeOf = (chat: string, folder: string) => offers.get(chat)?.get(folder)?.purpose;
export const offerAnswer = (chat: string, folder: string) =>
  offers.get(chat)?.get(folder)?.answerId;

/** Drops the chat's offers: a session started, or the user said not now. */
export function clearOffers(chat: string) {
  offers.delete(chat);
  cancelWorkRequest(chat);
}

// A session toggle by itself never asks the AI to continue. Remember only a
// missed request from the exact answer and checkout, never the command or text.
type Grant = {
  session: string;
  answerId: string;
  kind: 'commandsFine' | 'fetchesFine' | 'commitsFine';
};
const deferred = new Map<string, Grant>();
export function deferGrant(
  work: { chat: string; session: Session | null; answerId?: string },
  kind: Grant['kind']
) {
  if (work.session && work.answerId && sessionOf(work.chat)?.id === work.session.id)
    deferred.set(work.chat, { session: work.session.id, answerId: work.answerId, kind });
}
export function pendingGrant(chat: string, session: Session, answerId?: string) {
  const grant = deferred.get(chat);
  return grant &&
    grant.session === session.id &&
    grant.answerId === answerId &&
    !session[grant.kind]
    ? grant
    : undefined;
}
export function takeGrant(chat: string, session: string, kind: Grant['kind']) {
  const grant = deferred.get(chat);
  if (grant?.session !== session || grant.kind !== kind) return;
  deferred.delete(chat);
  return grant;
}

/** Remember saved launch names only. Restart goes through the usual settings and approval checks. */
export function previousPreviews() {
  return all().flatMap((s) =>
    live(s, Date.now())
      ? (s.runningPreviews ?? []).map((item) => ({ ...item, chat: s.chat, session: s.id }))
      : []
  );
}
export function rememberPreview(session: string, configuration: string, folder?: string) {
  const list = all();
  const s = list.find((row) => row.id === session && live(row, Date.now()));
  if (!s) return;
  const remaining = (s.runningPreviews ?? []).filter(
    (entry) => entry.configuration !== configuration
  );
  if (folder) remaining.push({ configuration, folder });
  if (!folder && remaining.length === (s.runningPreviews?.length ?? 0)) return;
  s.runningPreviews = remaining;
  save(list);
}

/** Re-evaluate a running native grant on edits and at a temporary grant's actual deadline. */
export function watchGrant(chat: string, check: () => boolean, revoke: () => void) {
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function verify() {
    clearTimeout(expiry);
    const current = sessionOf(chat);
    if (!check()) return revoke();
    if (current && !persistent(current))
      expiry = setTimeout(verify, Math.max(1, Date.parse(current.ends) - Date.now())).unref();
  }
  const release = onSessionChange(verify);
  verify();
  return () => {
    release();
    clearTimeout(expiry);
  };
}
