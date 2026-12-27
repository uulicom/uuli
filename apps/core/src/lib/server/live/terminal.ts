import { createHash } from 'node:crypto';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { projectKey, treeKey } from '../folder-defaults.ts';
import { macDesktop, worktreeDesktop } from '../homes.ts';
import { terminalGrant } from '../sign-in.ts';
import { checkoutIdentity } from './checkout-identity.ts';
import { effectiveSession } from './mode.ts';
import { linkedCheckout, type Worktree } from './worktree.ts';
import { addable } from './write-scope.ts';

// Match the project toolbar. A broken checkout must never fall back to the source folder.
export async function terminalScope(chat: string, expected: string) {
  if (!macDesktop() && !worktreeDesktop()) return null;
  const mem = await memory();
  const active = await mem.db.query('select 1 from chats where id=$1 and archived_at is null', [
    chat
  ]);
  if (!active.rows.length) return null;
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode) return null;
  const session = await effectiveSession(chat);
  if ((session?.id ?? '') !== expected) return null;
  const tree = session ? session.worktree : await mem.getSetting<Worktree>(treeKey(chat));
  const project = session
    ? (session.worktree?.source ?? session.folder)
    : ((await mem.getSetting<string>(projectKey(chat))) ?? tree?.source);
  if (!project) return null;
  const source = addable(project, access);
  if (!source.ok || (!session && source.kind !== 'code')) return null;
  if (tree && (tree.source !== source.path || !linkedCheckout(tree))) return 'unavailable';
  const worktreePath = tree?.folder ?? source.path;
  if (session && session.folder !== worktreePath) return null;
  const identity = checkoutIdentity(worktreePath);
  if (!identity) return null;
  const key = process.platform === 'win32' ? source.shown.toLowerCase() : source.shown;
  return terminalGrant({
    chat,
    session: expected,
    projectId: createHash('sha256').update(key).digest('hex'),
    worktreePath,
    identity
  });
}
