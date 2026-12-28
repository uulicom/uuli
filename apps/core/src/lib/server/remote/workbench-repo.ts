import { isUtf8 } from 'node:buffer';
import { createHmac, randomBytes } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { DiffTurn, RepoAction, Result } from '@uuli/remote-protocol';
import { z } from 'zod';
import { markedPrivate } from '../chat-privacy.ts';
import { proposalSnapshot } from './proposal.ts';
import { changedFiles, describe, inspectFile } from '../live/checkpoint-diff.ts';
import { changeDiff, previewRevert, revertTurn, reviewDiff } from '../live/checkpoint-review.ts';
import {
  capture,
  checkpointSpace,
  loadBytes,
  requireState,
  stored,
  visibleName
} from '../live/checkpoint-space.ts';
import { currentBranch } from '../live/worktree.ts';
import { validRef } from '../live/repo.ts';
import { assertActive } from './ledger.ts';
import { repoPreview } from './workbench-repo-preview.ts';

const chatId = z.uuid();
const offset = z.number().int().min(0).max(2_097_152).optional();
const scope = z.enum(['working', 'branch', 'turn']);
const turnId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const path = z.string().min(1).max(2048).refine(visibleName);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const repoActions = [
  z.strictObject({
    type: z.literal('repo.changes'),
    chatId,
    scope,
    approvalId: z
      .string()
      .regex(/^[\w-]{43}$/)
      .optional(),
    turnId: turnId.optional(),
    focus: path.optional(),
    offset
  }),
  z.strictObject({
    type: z.literal('repo.diff'),
    chatId,
    scope,
    approvalId: z
      .string()
      .regex(/^[\w-]{43}$/)
      .optional(),
    turnId: turnId.optional(),
    path,
    revision,
    offset
  }),
  z.strictObject({
    type: z.literal('repo.files'),
    chatId,
    directory: z.union([z.literal(''), path]).optional(),
    search: z.string().max(120).optional(),
    offset
  }),
  z.strictObject({
    type: z.literal('repo.read'),
    chatId,
    path,
    revision: revision.optional(),
    offset
  }),
  z.strictObject({
    type: z.literal('repo.change'),
    chatId,
    action: z.enum(['stage', 'unstage', 'discard']),
    path,
    revision,
    confirm: z.literal(true)
  }),
  z.strictObject({
    type: z.literal('repo.revert'),
    chatId,
    turnId,
    revision: revision.optional(),
    confirm: z.literal(true).optional()
  })
] as const;

const unavailable = 'Open this chat with repository access enabled on your computer.';
const stale = 'The checkout or review changed. Refresh Changes and review it again.';
const maxBytes = 94 * 1024;
// Leave space for the v4 response, authentication tag, base64 and transport
// envelope inside a 64 KiB wire frame. Other messages retain their own caps.
const diffBytes = 44 * 1024;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const protectedName =
  /^(?:\.npmrc|\.pypirc|\.netrc|\.authinfo|\.git-credentials|\.ssh|\.aws|\.gnupg|\.kube|\.docker|credentials(?:\..*)?|secrets?(?:\..*)?|\.secrets?(?:\..*)?)$/i;
function permitted(file: string) {
  return visibleName(file) && file.split('/').every((name) => !protectedName.test(name));
}

async function checkout(chat: string) {
  const { db } = await memory();
  const { rows } = await db.query<{ id: string; title_private: boolean | null }>(
    'select id, title_private from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!rows.length || (await markedPrivate(rows, db)).has(chat)) return;
  const space = await checkpointSpace(chat);
  if (!space?.git || !space.common || !space.current()) return;
  const branch = currentBranch(space.folder, space.common);
  if (branch === undefined) return;
  return {
    ...space,
    git: space.git,
    common: space.common,
    branch,
    allowed: (path: string) => permitted(path) && space.allowed(path),
    permitted: (path: string) => permitted(path) && space.permitted(path)
  };
}
type Checkout = NonNullable<Awaited<ReturnType<typeof checkout>>>;

async function latestTurn(c: Checkout) {
  const { rows } = await (
    await memory()
  ).db.query<DiffTurn>(
    'select turn_id as "turnId", created_at as "createdAt", files_changed as "filesChanged", added, removed from turn_checkpoints where chat_id=$1 and folder=$2 and identity=$3 order by created_at desc limit 1',
    [c.chat, c.folder, c.stamp]
  );
  const row = rows.at(0);
  return row && { ...row, createdAt: new Date(row.createdAt).toISOString() };
}

// Show the most recent checkpoint count in chat without scanning any files.
export async function repoSummary(
  chatId: string
): Promise<{ repository?: true; repoTurn?: DiffTurn }> {
  try {
    const c = await checkout(chatId);
    if (!c) return {};
    const repoTurn = await latestTurn(c);
    return c.current() ? { repository: true, ...(repoTurn ? { repoTurn } : {}) } : {};
  } catch {
    return {};
  }
}

// Keep desktop revision tokens here. A phone can only use the review it saw,
// on the same checkout, branch, session, path and scope.
const secret = randomBytes(32);
const tickets = new Map<string, { revision: string; expires: number }>();
function stamp(...fields: unknown[]) {
  return createHmac('sha256', secret).update(JSON.stringify(fields)).digest('hex');
}
function reviewFor(c: Checkout, peer: string) {
  const id = stamp(peer, c.chat, c.stamp, c.folder, c.active?.id, c.branch);
  function issue(revision: string, ...review: unknown[]) {
    const key = stamp(id, revision, ...review);
    tickets.delete(key);
    while (tickets.size >= 2048) tickets.delete(tickets.keys().next().value!);
    tickets.set(key, { revision, expires: Date.now() + 300_000 });
    return key;
  }
  function use(key: string, ...review: unknown[]) {
    const ticket = tickets.get(key);
    requireState(
      ticket && ticket.expires > Date.now() && stamp(id, ticket.revision, ...review) === key
    );
    return ticket.revision;
  }
  return { id, issue, use };
}
type Review = ReturnType<typeof reviewFor>;

function page<T>(all: T[], limit: number, size: number) {
  const items: T[] = [];
  for (const row of all) {
    size -= bytes(row) + 1;
    if (size < 0 || items.length >= limit) break;
    items.push(row);
  }
  return items;
}

// Share in-flight work only. A later refresh always gets a new Git snapshot.
// Keep mutations and other connections out of the same queue.
function joined<T>() {
  const requests = new Map<string, Promise<T>>();
  return (key: string, run: () => Promise<T>) => {
    const running = requests.get(key);
    if (running) return running;
    requireState(requests.size < 12);
    const task = run().finally(() => requests.delete(key));
    requests.set(key, task);
    return task;
  };
}
const reading = joined<Result>();
const scanning = joined<Awaited<ReturnType<typeof inventory>>>();

async function inventory(c: Checkout) {
  const tree = await capture(c);
  const head = await c.git.revision('HEAD');
  const previous = head ? await stored(c, head) : { tree: '', entries: new Map() };
  const changes = new Set(changedFiles(previous, tree, await c.git.index()));
  return { tree, changes };
}

async function browse(
  c: Checkout,
  review: Review,
  action: Extract<RepoAction, { type: 'repo.files' }>
): Promise<Result> {
  const prefix = action.directory ? action.directory + '/' : '';
  const search = action.search?.trim().toLowerCase();
  const offset = action.offset ?? 0;
  const { tree, changes } = await scanning(review.id, () => inventory(c));
  const names = new Map<string, { path: string; directory: boolean; changed?: boolean }>();
  for (const file of tree.entries.keys()) {
    if (!file.startsWith(prefix) || !permitted(file)) continue;
    if (search && !file.toLowerCase().includes(search)) continue;
    const slash = search ? -1 : file.indexOf('/', prefix.length);
    const name = slash < 0 ? file : file.slice(0, slash);
    const found = names.get(name);
    if (found && (found.changed || !changes.has(file))) continue;
    if (!c.allowed(file)) continue;
    names.set(name, { path: name, directory: slash >= 0, changed: changes.has(file) });
  }
  const sorted = [...names.values()].sort(
    (a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path)
  );
  const entries = page(sorted.slice(offset), 120, maxBytes - 512);
  const end = offset + entries.length;
  return { repoFiles: { entries, next: end < sorted.length ? end : undefined } };
}

async function read(
  c: Checkout,
  review: Review,
  action: Extract<RepoAction, { type: 'repo.read' }>
): Promise<Result> {
  const { path, offset = 0 } = action;
  requireState(permitted(path) && c.allowed(path));
  const tree = await capture(c);
  const entry = tree.entries.get(path);
  if (!entry) return { issue: 'This file is unavailable. Refresh Files and try again.' };
  const revision = stamp(review.id, path, entry);
  requireState(action.revision === revision || (!action.revision && !offset));
  const data = await loadBytes(c, tree, path);
  if (!data || data.length > 2 * 1024 * 1024)
    return { issue: 'Open this large file on your computer.' };
  if (data.includes(0) || !isUtf8(data)) return { issue: 'This file has no text preview.' };
  const source = data.toString('utf8');
  requireState(offset <= source.length);
  let end = Math.min(source.length, offset + 48 * 1024);
  while (bytes(source.slice(offset, end)) > maxBytes - 512)
    end = offset + Math.floor((end - offset) / 2);
  if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
  const text = source.slice(offset, end);
  return {
    repoSource: { text, revision, next: end < source.length ? end : undefined, truncated: false }
  };
}

async function changes(
  c: Checkout,
  review: Review,
  action: Extract<RepoAction, { type: 'repo.changes' }>
): Promise<Result> {
  const offset = action.offset ?? 0;
  if (action.approvalId) {
    const { approvalId, scope } = action;
    const snap = await proposalSnapshot(c, approvalId);
    requireState(
      !action.focus && !action.turnId && scope === (snap.kind === 'commit' ? 'working' : 'branch')
    );
    const list = await describe(c, snap.before, snap.after);
    requireState(list.total === snap.paths.length && snap.current() && offset < list.total);
    const revision = stamp(review.id, snap.binding);
    const files = page(list.files.slice(offset), 100, diffBytes - 2048).map((file) => ({
      ...file,
      revision: stamp(revision, file.path)
    }));
    const end = offset + files.length;
    return {
      repoChanges: {
        ...list,
        files,
        turns: [],
        git: true,
        scope,
        writable: false,
        branch: validRef(c.branch) ? c.branch : undefined,
        base: snap.base,
        proposal: { approvalId, revision, kind: snap.kind },
        next: end < list.total ? end : undefined
      }
    };
  }
  const turnId =
    action.scope === 'turn' ? (action.turnId ?? (await latestTurn(c))?.turnId) : undefined;
  const scope = action.scope === 'turn' && !turnId ? 'working' : action.scope;
  const list = await reviewDiff(
    c.chat,
    { scope, turnId, offset, focus: action.focus },
    { expected: c, permitted }
  );
  requireState('files' in list && list.git);
  const turns = page(list.turns, 100, 12 * 1024);
  const files = page(list.files, 100, diffBytes - bytes(turns) - 2048).map((file) => ({
    ...file,
    revision: review.issue(file.revision, scope, turnId, file.path)
  }));
  const next = offset + files.length;
  return {
    repoChanges: {
      ...list,
      files,
      turns,
      next: next < list.total ? next : undefined,
      turnId,
      scope,
      branch: validRef(c.branch) ? c.branch : undefined,
      writable: c.writable
    }
  };
}

async function detail(
  c: Checkout,
  review: Review,
  action: Extract<RepoAction, { type: 'repo.diff' }>
): Promise<Result> {
  const { scope, turnId, path, offset = 0 } = action;
  if (action.approvalId) {
    const snap = await proposalSnapshot(c, action.approvalId);
    requireState(
      !turnId &&
        scope === (snap.kind === 'commit' ? 'working' : 'branch') &&
        snap.paths.includes(path) &&
        action.revision === stamp(stamp(review.id, snap.binding), path)
    );
    const { view } = await inspectFile(
      c,
      path,
      snap.before,
      snap.after,
      undefined,
      true,
      repoPreview
    );
    requireState(snap.current());
    return diffPage(view, offset);
  }
  const revision = review.use(action.revision, scope, turnId, path);
  const result = await reviewDiff(
    c.chat,
    { scope, turnId, path, revision },
    { expected: c, permitted, preview: repoPreview }
  );
  requireState('lines' in result);
  return diffPage(result, offset);
}

function diffPage(result: NonNullable<Result['repoDiff']>, offset: number): Result {
  const used = bytes({ ...result, lines: [] });
  const limit = diffBytes - used - 512;
  requireState(limit > 1024);
  // Continuations retain original line numbers. Split before paging so an
  // oversized first line can never strand subsequent lines or split UTF-16.
  const rows = result.lines.flatMap((row) => {
    const max = Math.floor((limit - 128) / 6);
    if (row.text.length <= max || bytes(row) < limit) return [row];
    const parts: typeof result.lines = [];
    for (let pos = 0; pos < row.text.length;) {
      let end = Math.min(row.text.length, pos + limit - 128);
      while (end - pos > max && bytes(row.text.slice(pos, end)) > limit - 128)
        end = pos + Math.floor((end - pos) / 2);
      if (end < row.text.length && /[\uD800-\uDBFF]/.test(row.text[end - 1])) end--;
      parts.push({
        ...row,
        text: row.text.slice(pos, end),
        ...(pos ? { continuation: true } : {})
      });
      pos = end;
    }
    return parts;
  });
  requireState(offset <= rows.length);
  const lines = page(rows.slice(offset), 400, limit);
  const end = offset + lines.length;
  const more = end < rows.length;
  return {
    repoDiff: {
      ...result,
      lines,
      next: more && lines.length ? end : undefined,
      truncated: result.truncated || (more && !lines.length)
    }
  };
}

export async function verifyProposal(
  chatId: string,
  approvalId: string,
  revision: string | undefined,
  peer: string,
  active: () => boolean
) {
  const c = await checkout(chatId);
  requireState(c && revision);
  const id = reviewFor(c, peer).id;
  const snap = await proposalSnapshot(c, approvalId);
  const latest = await checkout(chatId);
  await assertActive(active);
  requireState(
    latest &&
      reviewFor(latest, peer).id === id &&
      snap.current() &&
      revision === stamp(id, snap.binding)
  );
  snap.authorize();
}

async function mutate(
  c: Checkout,
  review: Review,
  action: Extract<RepoAction, { type: 'repo.change' | 'repo.revert' }>,
  active: () => boolean,
  peer: string
): Promise<Result> {
  if (!c.writable) return { issue: 'Start a work session in this chat before changing files.' };
  const live = () => active() && c.current() && currentBranch(c.folder, c.common) === c.branch;
  async function verify() {
    const current = await checkout(c.chat);
    requireState(current?.writable && reviewFor(current, peer).id === review.id && live());
  }
  const guard = { verify, active: live };
  if (action.type === 'repo.change') {
    requireState(action.confirm === true && permitted(action.path));
    const revision = review.use(action.revision, 'working', undefined, action.path);
    await assertActive(live);
    tickets.delete(action.revision);
    await changeDiff(c.chat, action.action, action.path, revision, undefined, guard);
  } else if (action.confirm) {
    requireState(action.confirm === true && action.revision);
    const revision = review.use(action.revision, 'revert', action.turnId);
    await assertActive(live);
    tickets.delete(action.revision);
    await revertTurn(c.chat, action.turnId, revision, false, guard);
  } else {
    requireState(!action.revision);
    const plan = await previewRevert(c.chat, action.turnId);
    if (!plan.files.every((file) => permitted(file.path)) || bytes(plan) > maxBytes - 512)
      return { issue: 'Review this turn on your computer.' };
    return {
      repoRevert: { ...plan, revision: review.issue(plan.revision, 'revert', action.turnId) }
    };
  }
  return { saved: 'changed' };
}

export async function repoAction(
  action: RepoAction,
  active: () => boolean,
  peer: string
): Promise<Result> {
  await assertActive(active);
  const c = await checkout(action.chatId).catch(() => undefined);
  if (!c) return { issue: unavailable };
  const review = reviewFor(c, peer);
  try {
    const result =
      action.type === 'repo.change' || action.type === 'repo.revert'
        ? await mutate(c, review, action, active, peer)
        : await reading(stamp(review.id, action), () => {
            switch (action.type) {
              case 'repo.files':
                return browse(c, review, action);
              case 'repo.read':
                return read(c, review, action);
              case 'repo.changes':
                return changes(c, review, action);
              case 'repo.diff':
                return detail(c, review, action);
            }
          });
    await assertActive(active);
    const latest = await checkout(c.chat);
    requireState(c.current() && latest && reviewFor(latest, peer).id === review.id);
    requireState(bytes(result) <= (result.repoChanges || result.repoDiff ? diffBytes : maxBytes));
    return result;
  } catch {
    // Filesystem and Git errors may carry absolute paths. Keep details local.
    return { issue: stale };
  }
}
