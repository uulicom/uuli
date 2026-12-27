// Home never imports a provider transcript. The editable handoff names a checked
// version of one file. Only the chat's fenced read_ai_session can open its text.
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { DAY_MS, type AccessChoice } from '@uuli/contract';
import { folderOf, itemId, SESSION_APPS, type Transcript } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { referenceLine, type Continuation } from '../chats/project-discovery.ts';
import { threadKey } from './ai/developer-thread.ts';
import { markedPrivate } from './chat-privacy.ts';
import { folderAccess, guardedOf } from './folder-access.ts';
import { readHome } from './homes.ts';
import { inside, ordinaryWindowsPath, roots, titlesOnlyAt } from './live/scope.ts';
import type { Worktree } from './live/worktree.ts';
import { addable } from './live/write-scope.ts';

export const canContinue = (access: AccessChoice | null | undefined): access is AccessChoice =>
  !!(access?.liveReads && !access.privateMode && access.sources?.agents && access.aiReadsText);

export async function projectScope(home: string, access: AccessChoice) {
  const allowed = [...roots(access), home];
  const managed = join(allowed[0], 'Uuli Worktrees');
  const permissions = await folderAccess();
  function readable(path: string) {
    const guarded = guardedOf(normalize(path));
    return (!guarded || permissions[guarded] === 'allowed') && !titlesOnlyAt(path, access);
  }
  function inspect(raw: string) {
    if (
      !raw ||
      !isAbsolute(raw) ||
      raw.trim() !== raw ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(raw) ||
      (process.platform === 'win32' && !ordinaryWindowsPath(raw)) ||
      !allowed.some((root) => inside(root, raw)) ||
      !readable(raw)
    )
      return null;
    const folder = addable(raw, access);
    if (!folder.ok) {
      return folder.why === 'missing' && !inside(managed, raw) ? folder : null;
    }
    if (!readable(folder.path)) return null;
    return { ...folder, managed: inside(managed, folder.path) };
  }
  return { inspect, managed, permissions };
}

type Scope = Awaited<ReturnType<typeof projectScope>>;

// A Uuli checkout is never a project to import. Return to its one visible parent
// chat only when the saved checkout still belongs to the verified source.
async function owner(path: string, scope: Scope) {
  const top = join(scope.managed, relative(scope.managed, path).split(sep)[0]);
  const mem = await memory();
  const { rows } = await mem.db.query<{
    id: string;
    title_private: boolean | null;
    tree: Worktree;
  }>(
    `select c.id,c.title_private,s.value as tree from chats c
     join settings s on s.key='chat-worktree:'||c.id
     where s.value->>'folder'=$1 and c.archived_at is null and coalesce(c.context,'') not like 'handoff:%'`,
    [top]
  );
  if (rows.length !== 1 || (await markedPrivate(rows)).size) return;
  const { tree, id } = rows[0];
  const source = scope.inspect(tree.source);
  if (!source?.ok || source.managed || source.path !== tree.source) return;
  const { linkedCheckout } = await import('./live/worktree.ts');
  return linkedCheckout(tree) ? id : undefined;
}

const digest = (parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20);
const fileKey = (t: Transcript) => digest([t.app, t.id, t.path, t.size, t.mtime]);
export const reference = /^[0-9a-f]{40}$/;

type Candidate = { row: Continuation; session: Transcript };

async function describe(
  t: Transcript,
  scope: Scope,
  signal: AbortSignal
): Promise<Candidate | null> {
  const provider = SESSION_APPS[t.app];
  const raw = await folderOf(t, signal, 'continue');
  signal.throwIfAborted();
  let place: Pick<Continuation, 'location' | 'name' | 'path' | 'ownerChat'>;
  let identity: number[] | undefined;
  if (!raw) {
    if (t.app !== 'agy') return null;
    place = { location: 'unknown', name: provider + ' chat' };
  } else {
    const folder = scope.inspect(raw);
    if (!folder) return null;
    if (!folder.ok) {
      place = { location: 'missing', name: basename(raw) };
    } else {
      const info = await lstat(folder.path).catch(() => null);
      if (!info?.isDirectory()) return null;
      identity = [info.dev, info.ino, info.birthtimeMs];
      if (folder.managed) {
        const ownerChat = await owner(folder.path, scope);
        if (!ownerChat) return null;
        place = { location: 'verified', name: basename(folder.path), ownerChat };
      } else place = { location: 'verified', name: basename(folder.path), path: folder.shown };
    }
  }
  const stat = await lstat(t.path).catch(() => null);
  if (
    !stat?.isFile() ||
    stat.mtimeMs !== t.mtime ||
    stat.size !== t.size ||
    (await realpath(t.path).catch(() => null)) !== t.path
  )
    return null;
  const token = fileKey(t) + digest([stat.dev, stat.ino, stat.ctimeMs, raw, place, identity]);
  return { row: { token, provider, updatedAt: t.mtime, ...place }, session: t };
}

// Reuse only the user's first, already indexed prompt. Do not open messages for
// a title or display answers, command output or contents of other turns on Home.
async function titles(found: Candidate[]) {
  const wanted = new Map<string, Candidate>();
  for (const item of found) {
    const t = item.session;
    const key = t.app + ':' + (t.app === 'codex' ? basename(t.path, '.jsonl') : t.id);
    wanted.set(itemId({ source: 'agents', kind: 'prompt', key }) + ':0', item);
  }
  const { rows } = await (
    await memory()
  ).db.query<{ id: string; at: Date; text: string }>(
    `select id, at, text from passages where id=any($1::text[]) and source='agents'
     and kind='prompt' and from_me and at is not null`,
    [[...wanted.keys()]]
  );
  for (const { id, at, text } of rows) {
    const item = wanted.get(id);
    if (!item || new Date(at).getTime() !== Math.trunc(item.session.mtime)) continue;
    const label = text.replace(/[\p{C}\s]+/gu, ' ').trim();
    if (label) item.row.title = label.length > 90 ? label.slice(0, 89).trimEnd() + '…' : label;
  }
}

// Read a bounded number of headers across providers. No proposed step, project
// write or provider request happens on Home, on selection or on a stale link.
export async function continuations(
  all: Transcript[],
  access: AccessChoice,
  signal: AbortSignal,
  token?: string,
  withTitles = false
): Promise<Candidate[]> {
  const home = readHome();
  if (!home || !canContinue(access) || (token !== undefined && !reference.test(token))) return [];
  const scope = await projectScope(home, access);
  const seen = new Set<string>(),
    ambiguous = new Set<string>();
  for (const t of all) {
    const id = t.id.toLowerCase();
    if (seen.has(id)) ambiguous.add(id);
    seen.add(id);
  }
  const byApp = new Map<string, Transcript[]>();
  const cutoff = Date.now() - 60 * DAY_MS;
  for (const t of all) {
    if (t.parent || !t.size || ambiguous.has(t.id.toLowerCase()) || t.mtime < cutoff) continue;
    if (t.app !== 'claude' && t.app !== 'codex' && !(t.app === 'agy' && !access.titlesOnly?.length))
      continue;
    const app = byApp.get(t.app) ?? [];
    if (app.length >= 16 || (token && !token.startsWith(fileKey(t)))) continue;
    app.push(t);
    byApp.set(t.app, app);
  }
  const ids = [...byApp.values()].flat().map((item) => item.id);
  if (!ids.length) return [];
  // A native Uuli turn can also exist in the provider’s history. Its owning
  // chat controls visibility. Never expose a private or archived chat as a
  // new provider draft, or continue it from an unrelated working copy.
  const links = await (
    await memory()
  ).db.query<{ session: string; key: string }>(
    `select value->>'id' as session, key from settings
     where starts_with(key,$2) and value->>'id'=any($1::text[])`,
    [ids, threadKey('')]
  );
  const found: Candidate[] = [];
  for (let i = 0; i < 16; i += 4) {
    signal.throwIfAborted();
    const batch = [...byApp.values()].flatMap((app) => app.slice(i, i + 4));
    if (!batch.length) break;
    for (const item of await Promise.all(batch.map((t) => describe(t, scope, signal)))) {
      if (!item || (token && token !== item.row.token)) continue;
      if (
        links.rows.some(
          (l) =>
            l.session === item.session.id &&
            (!item.row.ownerChat || l.key !== threadKey(item.row.ownerChat))
        )
      )
        continue;
      found.push(item);
    }
    if (found.length >= 12 || token) break;
  }
  found.sort((a, b) => b.session.mtime - a.session.mtime);
  found.splice(12);
  if (withTitles && found.length && access.deep?.aiPrompts) await titles(found);
  if (JSON.stringify(scope.permissions) !== JSON.stringify(await folderAccess())) return [];
  signal.throwIfAborted();
  return found;
}

export function handoff({ provider, token }: Continuation) {
  return (
    `Pick up my work from ${provider}. Summarize what changed and what’s left, then suggest the next step. Wait for me before making changes.` +
    referenceLine(provider, token)
  );
}
