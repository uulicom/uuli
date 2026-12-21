import { memory } from '@uuli/memory';
import type { LinkedPull } from '../../chats/resources.ts';
import type { Environment } from './development.ts';
import { developmentFor } from './development.ts';
import { folderKey } from '../folder-defaults.ts';
import { previewHead } from './worktree.ts';
import type { Session } from './session.ts';
import { githubCall } from './pull-watch.ts';

const grants = new Map<string, Set<string>>();

// A local Developer Mode checkout follows commits. A reviewed pull keeps its exact revision.
export async function followsLocal(s: Session, head: string) {
  if (!s.worktree?.initial || !s.preset?.native || !s.preset.native.developer) return false;
  const links = await (
    await memory()
  ).getSetting<Record<string, LinkedPull>>('linked-pulls:' + s.chat);
  return !Object.values(links ?? {}).some(
    (p) => p.kind === 'checkout' && (p.sha === head || p.sha === s.worktree?.initial)
  );
}
export async function trustedRevision(s: Session, allowLocal = false) {
  const tree = s.worktree!;
  const head = await previewHead(tree);
  if (!head) return;
  const links = await (
    await memory()
  ).getSetting<Record<string, LinkedPull>>('linked-pulls:' + s.chat);
  const pulls = Object.values(links ?? {}).filter((p) => p.kind === 'checkout' && p.sha === head);
  if (pulls.length) {
    if (!s.fetchesFine) return;
    if (pulls.length !== 1) return;
    const [pull] = pulls;
    try {
      const { origin, verifiedPull } = await import('./github.ts');
      const repo = await origin(tree.folder);
      if (
        repo !== pull.repo ||
        !(await githubCall(s.chat, Buffer.byteLength(repo + pull.number), () =>
          verifiedPull(repo, pull.number, head)
        ))
      )
        return;
    } catch {
      return;
    }
  } else if (!tree.initial || (!allowLocal && head !== tree.initial)) return;
  return head;
}

export async function privateAccess(s: Session, env: Environment) {
  const verified = await trustedRevision(s);
  // Only a reviewed clean revision may get a session-only grant after a local commit.
  const head =
    verified ?? (s.preset?.native && s.worktree ? await previewHead(s.worktree) : undefined);
  if (!head) return;
  const stamp = JSON.stringify([s.folder, head, env.stamp]);
  const reusable =
    verified && env.launch.access === 'always'
      ? ('always' as const)
      : grants.get(s.id)?.has(stamp)
        ? ('session' as const)
        : undefined;
  return { head, stamp, reusable, revisionOnly: !verified };
}

export function allowSession(id: string, stamp: string) {
  const set = grants.get(id) ?? new Set<string>();
  set.add(stamp);
  grants.set(id, set);
}
export function forgetSession(id: string) {
  grants.delete(id);
}

// The card may stay open while the user edits Folder Settings. Only replace
// the exact configuration reviewed, preserving unrelated settings.
export async function allowAlways(s: Session, env: Environment) {
  const config = {
    launches: env.launches.map((l) => (l === env.launch ? { ...l, access: 'always' as const } : l))
  };
  const db = (await memory()).db;
  const result = await db.query(
    "update settings set value=jsonb_set(value,'{development}',$1::jsonb) where key=$2 and value->'development'=$3::jsonb and value->>'project'=$4 and value->'isolated'='true'::jsonb returning key",
    [JSON.stringify(config), folderKey(env.ctx.path[0].id), JSON.stringify(env.config), env.project]
  );
  if (!result.rows.length) return;
  const current = await developmentFor(s, env.launch.name);
  if (
    !current ||
    current.ctx.stamp !== env.ctx.stamp ||
    current.root !== env.root ||
    current.launch.access !== 'always'
  )
    return;
  return current;
}
