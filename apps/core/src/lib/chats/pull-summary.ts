import { pullLabels, type PullState, type PullStatus } from './pull-status.ts';
import type { ChatResources, PlannedPull, LinkedPull } from './resources.ts';
import { kindOf } from './forge.ts';

type State = PullState | PlannedPull['state'] | 'checkout' | 'published';
export function mergedPull(state: State) {
  return [
    'merged',
    'monitoring',
    'awaitingDraft',
    'ciPassed',
    'ciFailed',
    'ciUnknown',
    'ciStopped',
    'ciSkipped',
    'noCI',
    'draftReady',
    'noDraft'
  ].includes(state);
}
export function failedPull(state: State) {
  return state === 'failed' || state === 'ciFailed';
}
export function pullTone(state: State) {
  if (failedPull(state) || state === 'review') return 'text-status-danger-label';
  if (mergedPull(state)) return 'text-accent-label';
  if (state === 'created' || state === 'green') return 'text-status-success-label';
  if (['waiting', 'confirming', 'uncertain', 'changed', 'paused'].includes(state))
    return 'text-status-caution-label';
  return 'text-content-secondary';
}
export function pullIcon(state: State) {
  if (failedPull(state) || state === 'review') return 'alert';
  if (mergedPull(state)) return 'merge';
  if (state === 'queued') return 'clock';
  if (state === 'waiting' || state === 'confirming') return 'refresh';
  if (state === 'green') return 'check';
  return 'pull';
}
function label(state: State, repo?: string) {
  switch (state) {
    case 'queued':
      return 'Waiting';
    case 'building':
      return 'Building';
    case 'checkout':
      return 'Checked out';
    case 'published':
      return 'Published';
    case 'created':
      return repo && kindOf(repo) === 'gitlab' ? 'MR open' : 'PR open';
    case 'waiting':
    case 'confirming':
      return 'Checking';
    case 'failed':
      return 'Failed';
    case 'green':
      return 'Ready';
    default:
      return pullLabels[state];
  }
}
type Item = { title: string; state: State; link?: LinkedPull };
export function pullSummary(
  chat: string,
  children: Iterable<string>,
  resources: ChatResources,
  jobs: Record<string, PullStatus>
) {
  const byKey = new Map<string, Item>();
  const planned: Item[] = [];
  const active = new Set<string>();
  for (const id of [chat, ...children]) {
    const job = jobs[id];

    const links = resources.links[id] ?? [];
    for (const link of links) {
      const key = link.repo + '#' + link.number;

      if (!byKey.has(key) || (!active.has(key) && link.state))
        byKey.set(key, { link, title: link.title ?? link.repo, state: link.state ?? link.kind });
    }
    if (job) {
      const key = job.repo + '#' + job.number;
      const link = links.find((l) => l.repo === job.repo && l.number === job.number);
      if (!active.has(key) && (!link || link.sha === job.sha)) {
        byKey.set(key, {
          link: link ?? { repo: job.repo, number: job.number, sha: job.sha, kind: 'published' },
          title: link?.title ?? job.branch,
          state: job.state
        });
        active.add(key);
      }
    }
    for (const plan of resources.plans?.[id] ?? []) planned.push(plan);
  }
  const titles = new Set(Array.from(byKey.values(), (item) => item.link?.title));
  const rows = [...byKey.values(), ...planned.filter((item) => !titles.has(item.title))].map(
    (item) => ({ ...item, label: label(item.state, item.link?.repo) })
  );
  const failed = rows.filter((r) => failedPull(r.state)).length;
  const merged = rows.filter((r) => mergedPull(r.state)).length;
  // Historical links can still say Checking after their watch ends.
  const inProgress = rows.filter(
    ({ state, link }) =>
      state === 'building' ||
      ((state === 'waiting' || state === 'confirming') &&
        link &&
        active.has(link.repo + '#' + link.number))
  ).length;
  return { rows, failed, inProgress, merged, total: rows.length };
}
export type PullSummary = ReturnType<typeof pullSummary>;
