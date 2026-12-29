import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { projectActions } from '../../chats/repo-config.ts';
import { readRepoConfig, reviewRepository } from '../repo-config.ts';
import { titlesOnlyAt } from './scope.ts';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { projectKey, treeKey } from '../folder-defaults.ts';
import { macDesktop, worktreeDesktop } from '../homes.ts';
import { terminalGrant } from '../sign-in.ts';
import { canRecoverTerminal } from './session.ts';
import { checkoutIdentity, matchesCheckoutIdentity } from './checkout-identity.ts';
import { effectiveSession } from './mode.ts';
import { commonDir, startingWork, linkedCheckout, type Worktree } from './worktree.ts';
import { remoteHost, terminalSSH } from '../hosts/ssh-transport.ts';
import { addable } from './write-scope.ts';

// Never infer consent from a failed checkout check. Only an absent folder
// qualifies. Inaccessible, replaced and unverified checkouts stay blocked.
function missing(folder: string) {
  try {
    return !lstatSync(folder, { throwIfNoEntry: false });
  } catch {
    return false;
  }
}

export const actionRequest = z.strictObject({
  id: z.string().max(48),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.boolean()
});
export async function terminalScope(
  chat: string,
  expected: string,
  original?: string,
  action?: z.infer<typeof actionRequest>,
  openTerminal = false
) {
  return resolveScope(chat, expected, original, false, action, openTerminal);
}
// Reuse the native terminal checks. Only visible repository chats can share an existing tab.
export async function sharedTerminalCheckout(chat: string, expected: string) {
  const grant = await resolveScope(chat, expected, undefined, true);
  if (!grant || typeof grant === 'string' || !('payload' in grant)) return;
  const { scope } = JSON.parse(grant.payload);
  return JSON.stringify(scope);
}

async function resolveScope(
  chat: string,
  expected: string,
  original: string | undefined,
  phone: boolean,
  action?: z.infer<typeof actionRequest>,
  openTerminal = false
) {
  if (!macDesktop() && !worktreeDesktop()) return null;
  const mem = await memory();
  const active = await mem.db.query<TitledChat>(
    'select id,title_private from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!active.rows.length || (phone && (await markedPrivate(active.rows)).size)) return null;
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
  if (tree && tree.source !== source.path) return 'unavailable';
  let worktreePath = tree?.folder ?? source.path;
  let reviewedRoot: string | undefined;
  if (tree && !linkedCheckout(tree)) {
    if (
      session ||
      startingWork(chat) ||
      !canRecoverTerminal(chat) ||
      !missing(tree.folder) ||
      commonDir(source.path) !== tree.common ||
      (tree.identity && !matchesCheckoutIdentity(tree.common, tree.identity.common))
    )
      return 'unavailable';
    reviewedRoot = checkoutIdentity(source.path);
    if (!reviewedRoot) return null;
    // This revision binds the choice to the project and missing copy shown.
    // Only the server determines the path and signs the actual terminal grant.
    const revision = tree.identity
      ? createHash('sha256')
          .update(
            JSON.stringify([
              chat,
              reviewedRoot,
              tree.source,
              tree.common,
              tree.folder,
              tree.identity
            ])
          )
          .digest('hex')
      : undefined;
    if (original === undefined) return { recovery: { project: source.shown, original: revision } };
    if (original !== revision) return null;
    worktreePath = source.path;
  } else if (original !== undefined) return null;
  if (session && session.folder !== worktreePath) return null;
  const identity = checkoutIdentity(worktreePath, reviewedRoot);
  if (!identity || (phone && !commonDir(worktreePath))) return null;
  const key = process.platform === 'win32' ? source.shown.toLowerCase() : source.shown;
  const host = await remoteHost(chat);
  if (host && (action || phone)) return null;
  let launch;
  if (action) {
    if (original || !access.aiReadsText || titlesOnlyAt(worktreePath, access)) return null;
    const selected = await mem.getSetting<string>(projectKey(chat));
    if (
      (selected && selected !== source.shown && selected !== source.path) ||
      (tree && !tree.identity)
    )
      return null;
    const { registeredProject } = await import('../projects.ts');
    if (!(await registeredProject(source.shown))) return null;
    const review = await reviewRepository(source.shown, 'inspect');
    if (
      review.state !== 'applied' ||
      review.problem ||
      review.revision !== action.revision ||
      !review.config
    )
      return null;
    const current = readRepoConfig(worktreePath);
    if (!current || !('revision' in current) || current.revision !== review.revision) return null;
    const task = projectActions(review.config, review.revision).find((t) => t.id === action.id);
    if (!task || (task.confirm && !action.confirmed)) return null;
    let cwd = worktreePath;
    for (const part of task.cwd?.split('/') ?? []) {
      if (part === '.') continue;
      cwd = join(cwd, part);
      if (
        !checkoutIdentity(cwd) ||
        lstatSync(join(cwd, '.git'), { throwIfNoEntry: false }) ||
        titlesOnlyAt(cwd, access)
      )
        return null;
    }
    launch = { name: task.name, command: task.command, cwd };
  }
  return terminalGrant({
    ...(launch ? { launch } : {}),
    ...(host
      ? {
          remote: {
            ...(await terminalSSH(chat, host, openTerminal)),
            folder: host.folder,
            open: openTerminal
          }
        }
      : {}),
    chat,
    session: expected,
    projectId: createHash('sha256').update(key).digest('hex'),
    worktreePath,
    identity
  });
}
