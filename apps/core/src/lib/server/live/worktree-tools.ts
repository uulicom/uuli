import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import {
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
import { chatCheckouts, worktreeDirty, linkedCheckout, type Worktree } from './worktree.ts';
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
    const { openProjectApp } = await import('../project-apps.ts');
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

export async function worktreeList() {
  const state = await managedRoot();
  if (!state) return [];
  const db = (await memory()).db;
  const { rows } = await db.query<{ id: string }>('select id from chats');
  const linked = await chatCheckouts(rows.map((r) => r.id));
  const byPath = new Map(linked.map((c) => [c.folder, c]));
  const dirs = await readdir(state.root, { withFileTypes: true });
  return dirs
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const match = byPath.get(join(state.root, name));
      return { name, chat: match?.chat, session: match?.id };
    })
    .sort((a, b) => Number(!!b.session) - Number(!!a.session) || a.name.localeCompare(b.name));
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
