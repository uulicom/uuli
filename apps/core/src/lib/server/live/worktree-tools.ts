import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import {
  trashFiles,
  openProjectApp,
  openApp,
  openItem,
  os,
  linuxWorktreeAvailable,
  windowsWorktreeAvailable,
  run
} from '@uuli/platform';
import { pathToFileURL } from 'node:url';
import { macCommandsAvailable } from './mac-command.ts';
import { readHome, worktreeDesktop } from '../homes.ts';
import { readdir, realpath, lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { checkoutLocks, sessionOf, type Checkout } from './session.ts';
import { commandsRunning } from './guard.ts';

import {
  reviewRemoval,
  removeWorktree,
  linked,
  historicalTree,
  keptKey,
  type KeptTree,
  chatCheckouts,
  worktreeDirty,
  linkedCheckout,
  type Worktree
} from './worktree.ts';
import { gitFileName } from './worktree-paths.ts';
import { addable } from './write-scope.ts';
import { appBundle } from '../../chats/worktree-apps.ts';

// Clicks name only a destination. Resolve the directory from the live session.
export async function worktreeTool(tree: Worktree, tool: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    (!macCommandsAvailable() && !worktreeDesktop()) ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    !addable(tree.source, access).ok ||
    !linkedCheckout(tree)
  )
    return { ok: false };
  if (os !== 'darwin') {
    if (tool === 'Finder') return { ok: (await openItem(tree.folder)) === true };

    return { ok: await openProjectApp(tool, tree.folder) };
  }
  const bundle = appBundle(tool);
  return {
    ok: !!bundle && (await openApp(bundle, pathToFileURL(tree.folder + '/').href)) === true
  };
}

// The managed directory is shared by Dev and the installed app. Only this
// profile's saved checkouts may lead to chat actions or cleanup.
async function managedRoot() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const home = readHome();
  const local = worktreeDesktop() && (windowsWorktreeAvailable() || linuxWorktreeAvailable());
  if (
    (!macCommandsAvailable() && !local) ||
    !home ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode
  )
    return;
  const root = join(await realpath(home), 'Uuli Worktrees');
  if ((await realpath(root).catch(() => null)) !== root || !(await lstat(root)).isDirectory())
    return;
  return { root, access };
}

export const retentionKey = 'worktree-retention-days';
export const retentionOptions = [0, 1, 7, 14, 30, 90];
export async function retentionDays() {
  const days = await (await memory()).getSetting<number>(retentionKey);
  return days == null ? 7 : retentionOptions.includes(days) ? days : 0;
}

async function inventory() {
  const state = await managedRoot();
  if (!state) return [];
  const db = (await memory()).db;
  const { rows } = await db.query<{ id: string; archived_at: string | null }>(
    'select id,archived_at from chats'
  );
  const archived = new Map(
    rows.map((r) => [r.id, r.archived_at ? new Date(r.archived_at).getTime() : null])
  );
  const links = await chatCheckouts([...archived.keys()]);
  const kept = await db.query<{ key: string; value: KeptTree }>(
    "select key,value from settings where key like 'kept-worktree:%'"
  );
  const saved = new Map(kept.rows.map((r) => [r.key, r.value]));
  const days = await retentionDays();
  const dirs = await readdir(state.root, { withFileTypes: true });
  const names = new Set(dirs.map((d) => d.name));
  return (
    dirs
      .filter((d) => d.isDirectory())
      // What a conflict choice replaced belongs to the checkout beside it.
      .filter(
        ({ name }) =>
          !name.endsWith('.uuli-replaced') || !names.has(name.slice(0, -'.uuli-replaced'.length))
      )
      .map(({ name }) => {
        const folder = join(state.root, name);
        const owners = links.filter((c) => c.folder === folder);
        const match = owners[0];
        const copy = saved.get(keptKey(folder));
        // Only enroll copies kept under this policy. Restoring the chat suspends cleanup.
        const eligible =
          copy?.at &&
          copy.tree.identity &&
          (owners.some((c) => c.chat === copy.chat) || !archived.has(copy.chat)) &&
          owners.every(
            (c) =>
              archived.get(c.chat) &&
              c.worktree?.identity?.folder === copy.tree.identity?.folder &&
              c.worktree?.identity?.common === copy.tree.identity?.common
          );
        const expires =
          days && eligible
            ? Math.max(copy.at, ...owners.map((c) => archived.get(c.chat)!)) + days * 86400000
            : undefined;
        return { name, folder, owners, copy, expires, chat: match?.chat, session: match?.id };
      })
  );
}

export async function worktreeList() {
  return (await inventory())
    .map(({ name, chat, session, expires, owners }) => ({
      name,
      chat,
      session,
      ...(expires ? { expires } : {}),
      ...(owners.length > 1 ? { shared: true } : {})
    }))
    .sort((a, b) => Number(!!b.session) - Number(!!a.session) || a.name.localeCompare(b.name));
}

function candidate(
  row: Awaited<ReturnType<typeof inventory>>[number],
  manual: boolean
): Checkout | undefined {
  if (row.owners.length) return row.owners[0];
  const saved = row.copy ?? (manual ? historicalTree(row.folder) : undefined);
  if (saved?.tree.folder === row.folder && saved.tree.identity && linked(saved.tree))
    return { chat: saved.chat, id: null, folder: row.folder, worktree: saved.tree };
}

export async function reviewKept(name: string, busy: (chat: string) => boolean, token?: string) {
  const row = (await inventory()).find((r) => r.name === name);
  const c = row && !row.owners.length && candidate(row, true);
  if (
    !c ||
    busy(c.chat) ||
    commandsRunning(c.folder) ||
    checkoutLocks(c.folder, new Set([c.chat])).length
  )
    return { ok: false, message: 'Couldn’t verify an unused worktree in this profile.' };
  if (token !== undefined) return removeWorktree(c, 'trash', token, () => busy(c.chat));
  const review = await reviewRemoval(c);
  return 'reason' in review
    ? { ok: false, message: review.reason }
    : { ok: true, name, dirty: review.dirty, token: review.token };
}

export async function pruneWorktrees(now = Date.now(), trash = trashFiles) {
  if (!(await retentionDays())) return;
  const { waiting } = await import('../chats.ts');
  const { workers } = await import('../workflows/active.ts');
  const { previewActive } = await import('./dev-server.ts');
  for (const row of await inventory()) {
    if (!row.expires || row.expires > now) continue;
    const c = candidate(row, false);
    if (!c?.worktree?.identity || !linked(c.worktree)) continue;
    const group = row.owners.length ? row.owners : [c];
    const busy = () =>
      group.some(
        ({ chat }) =>
          !!sessionOf(chat) || waiting(chat).thinking || workers.has(chat) || previewActive(chat)
      ) || !!commandsRunning(c.folder);
    if (busy()) continue;
    const review = await reviewRemoval(c, group);
    if ('reason' in review || review.dirty || review.orphan) continue;
    await removeWorktree(c, 'trash', review.token, busy, trash, group, async () => {
      const current = (await inventory()).find((r) => r.folder === row.folder);
      return (
        !!current &&
        current.expires === row.expires &&
        current.copy?.chat === row.copy?.chat &&
        current.owners.length === row.owners.length &&
        current.owners.every((owner) => row.owners.some((previous) => previous.chat === owner.chat))
      );
    });
  }
}

export async function worktreeDetails(name: string, chat?: string, open = false) {
  const state = await managedRoot();
  if (!state || !name || basename(name) !== name || !gitFileName(name)) return { ok: false };
  const folder = join(state.root, name);
  if ((await realpath(folder).catch(() => null)) !== folder || !(await lstat(folder)).isDirectory())
    return { ok: false };
  if (open && os !== 'darwin') return { ok: (await openItem(folder)) === true };
  if (open)
    return { ok: (await openApp('com.apple.finder', pathToFileURL(folder + '/').href)) === true };
  const match = chat ? (await chatCheckouts([chat])).find((c) => c.folder === folder) : undefined;
  const tree = match?.worktree;
  const checkout = tree && addable(tree.source, state.access).ok && linkedCheckout(tree);
  const [bytes, dirty] = await Promise.all([
    checkoutSize(folder),
    tree && checkout ? worktreeDirty(tree) : undefined
  ]);
  return {
    ok: true,
    bytes,
    dirty,
    branch: checkout ? (checkout.branch ?? 'Detached HEAD') : undefined,
    session: match?.id
  };
}

// Windows has no system du. Count only regular files in the managed checkout,
// skipping junctions and other links. Omit the size if the walk is too large.
async function checkoutSize(folder: string) {
  if (os !== 'win32') {
    const usage = await run('/usr/bin/du', ['-skx', folder], { env: { PATH: '/usr/bin:/bin' } });
    const size = usage.ok ? Number(usage.stdout.split('\t')[0]) : NaN;
    return Number.isFinite(size) ? size * 1024 : undefined;
  }
  try {
    const pending = [folder];
    let bytes = 0;
    let budget = 20000;
    while (pending.length) {
      const dir = pending.pop()!;
      if ((await realpath(dir)) !== dir || !(await lstat(dir)).isDirectory()) return;
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (--budget < 0) return;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) pending.push(path);
        if (entry.isFile()) bytes += (await lstat(path)).size;
      }
    }
    return bytes;
  } catch {
    return;
  }
}
