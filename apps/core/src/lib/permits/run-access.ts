import type { RunEnvelope } from '../server/workflows/envelope.ts';
import { AI_NAME } from '../chats/progress.ts';
import type { ChatProfile } from '../chats/models.ts';
import type { ChatBatch, ChatSelection, WorkerPick, WorkerProfile } from './types.ts';

type Profile = RunEnvelope['approvedProviders'][number];

export const sameProfile = (a: Profile, b: Profile) =>
  a.cli === b.cli && a.profileId === b.profileId;

// Switching a worker must not also grant access to the suggested login.
// Keep existing team grants and any login still required by another assignment.
export function requiredProfiles(
  batch: ChatBatch,
  taskProfiles?: string[],
  targets?: ChatSelection['taskTargets']
): Profile[] {
  const original = batch.envelope?.approvedProviders ?? [];
  if (!taskProfiles && !targets) return original;
  const required = original.filter(
    (p) =>
      batch.previousEnvelope?.approvedProviders.some((prior) => sameProfile(prior, p)) ||
      !batch.tasks.some((t) => t.cli === p.cli && t.profileId === p.profileId)
  );
  for (const [i, task] of batch.tasks.entries()) {
    const cli = targets?.[i]?.cli ?? task.cli;
    const profileId = targets?.[i]?.profileId ?? taskProfiles?.[i] ?? task.profileId;
    if (cli && profileId && !required.some((p) => p.cli === cli && p.profileId === profileId))
      required.push({ cli, profileId });
  }
  return required;
}

export function offered(profiles: WorkerProfile[], pick: WorkerPick) {
  const profile = profiles.find((p) => sameProfile(p, pick));
  if (!profile || pick.effort === 'persistent') return false;
  if (!pick.model) return !profile.model && pick.effort === profile.effort;
  const model = profile.models.find((m) => m.id === pick.model);
  return !!model && (pick.effort ? model.efforts.includes(pick.effort) : !model.defaultEffort);
}

// Restore the proposed model when returning to its login. A provider change
// starts with that provider's folder preferences, never the previous model.
export function workerPick(
  batch: ChatBatch,
  task: ChatBatch['tasks'][number],
  cli: WorkerPick['cli'],
  login?: string
): WorkerPick {
  const profiles = batch.workerProfiles?.filter((p) => p.cli === cli) ?? [];
  const suggested =
    task.cli === cli
      ? task.profileChoices
        ? task.reviewedProfile
        : task.profileId
      : (batch.envelope?.workerLogins?.[cli] ??
        batch.teamLogins?.[cli] ??
        (profiles.length === 1 ? profiles[0].profileId : undefined));
  const profile = profiles.find((p) => p.profileId === (login ?? suggested));
  if (!profile) return { cli, profileId: '', model: '', effort: '' };
  const profileId = profile.profileId;
  const proposed =
    task.cli === cli &&
    (task.profileChoices?.find((p) => p.profileId === profileId) ??
      (profileId === task.profileId ? task.workerChoice : undefined));
  const { model, effort } = proposed || profile;
  return { cli, profileId, model: model ?? '', effort: effort ?? '' };
}

export function profileName(p: Profile, profiles: ChatBatch['providers']) {
  const name = Object.hasOwn(AI_NAME, p.cli) ? AI_NAME[p.cli as keyof typeof AI_NAME] : p.cli;
  const label = profiles?.find((a) => sameProfile(p, a))?.label || 'Unavailable profile';
  return label === name ? name : name + ' · ' + label;
}

/** A reviewed Git choice includes the full commit. Keep it in the payload and show a short ref. */
export function baseLabel(base: string) {
  if (base === 'HEAD') return 'Current checkout';
  const pin = /^(.+@)?([a-f0-9]{40}|[a-f0-9]{64})$/.exec(base);
  return pin ? (pin[1] ?? '') + pin[2].slice(0, 10) : base;
}

/** Only the initial roster is required. Additional approved profiles are opt-in. */
export function reviewedScope(
  scope: RunEnvelope,
  required: Profile[],
  desktop = false,
  previous?: RunEnvelope
): RunEnvelope {
  const approvedProviders: Profile[] = [];
  for (const p of [...required, ...scope.approvedProviders]) {
    if (!approvedProviders.some((a) => sameProfile(a, p))) {
      approvedProviders.push({ cli: p.cli, profileId: p.profileId });
    }
  }
  // Only the desktop review can include setup. Never copy it from an old proposal.
  const {
    softBudget,
    autoForAll: _all,
    allowDependencySetup: _previous,
    allowPackageInstalls,
    ...rest
  } = scope;
  return {
    ...rest,
    approvedProviders,
    ...(desktop &&
      scope.project &&
      scope.posture === 'auto_worktree' && {
        allowPackageInstalls:
          allowPackageInstalls ?? previous?.allowPackageInstalls ?? (!previous && !_previous)
      }),
    allowLocalPreviews: !!scope.project && scope.posture !== 'plan' && scope.allowLocalPreviews,
    ...(softBudget?.maxMinutes != null || softBudget?.maxWorkers != null ? { softBudget } : {})
  };
}

// One displayed login per provider, plus any other logins explicitly chosen
// or required by an assignment. A second account is never an implicit grant.
export function autoForAll(
  value: RunEnvelope,
  required: Profile[],
  batch: ChatBatch,
  picks: Record<string, string>,
  targets?: ChatSelection['taskTargets'],
  desktop = false
) {
  const scope = reviewedScope(
    { ...value, posture: 'auto_worktree', autoForAll: true },
    required,
    desktop,
    batch.previousEnvelope
  );
  scope.autoForAll = true;
  // Keeping an existing opt-in must not add newly connected logins.
  const providers = batch.previousEnvelope?.autoForAll ? [] : (batch.providers ?? []);
  const groups = [...new Set(providers.map((p) => p.cli))].flatMap((cli) => {
    if (
      batch.tasks.some(
        (t, i) =>
          // Switching providers must not also opt the original provider back in.
          targets?.[i]?.cli === cli ||
          (t.cli === cli &&
            (t.workerChoice || t.profileChoices?.length || t.agentId?.startsWith('inline-')))
      )
    )
      return [];
    const options = providers.filter((p) => p.cli === cli);
    const extra = value.approvedProviders.filter((p) => p.cli === cli);
    const chosen =
      picks[cli] ??
      (extra.length === 1 ? extra[0].profileId : undefined) ??
      value.workerLogins?.[cli] ??
      batch.teamLogins?.[cli] ??
      (options.length === 1 ? options[0].profileId : '');
    const id = options.find((p) => p.profileId === chosen)?.profileId;
    if (id) {
      if (!scope.approvedProviders.some((p) => p.cli === cli && p.profileId === id))
        scope.approvedProviders.push({ cli, profileId: id });
      if (options.length > 1) scope.workerLogins = { ...scope.workerLogins, [cli]: id };
    }
    return options.length > 1 ||
      (batch.teamLogins?.[cli] && batch.teamLogins[cli] !== options[0].profileId)
      ? [{ cli, options, id }]
      : [];
  });
  return { scope, groups };
}

export function reviewIssue(scope: RunEnvelope, initialWorkers = 1) {
  const { maxWorkers, maxMinutes } = scope.softBudget ?? {};
  const valid = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
  if (!scope.approvedProviders.length) return 'Choose a team with a connected profile.';
  if (!valid(scope.maxConcurrency, 16)) return 'Choose 1 to 16 workers at a time.';
  if (maxWorkers != null && !valid(maxWorkers, 100))
    return 'Set the worker limit to a whole number from 1 to 100.';
  if (maxWorkers != null && maxWorkers < initialWorkers)
    return 'Allow at least ' + initialWorkers + ' workers for this team.';
  if (maxMinutes != null && !valid(maxMinutes, 1440))
    return 'Set the time limit to a whole number from 1 to 1,440 minutes.';
  return '';
}

export function teamProfiles(profiles: ChatProfile[]) {
  return profiles
    .filter((p) => !p.limited && !p.textLimit && !p.chatOnly && !p.signInId)
    .map((p) => ({ cli: p.cli, profileId: p.id, label: p.label }));
}

export const DEFAULT_WORKER_LIMIT = 6;

export function initialAccess(
  library: { project?: string; canElevate?: boolean; maxWorkers?: number },
  preferences: (string | undefined)[],
  baseBranch = 'HEAD'
): RunEnvelope {
  const posture =
    !library.project || preferences.every((x) => x === 'plan')
      ? 'plan'
      : library.canElevate && preferences.includes('auto')
        ? 'auto_worktree'
        : 'ask';
  return {
    version: 1,
    project: library.project ? { path: library.project, baseBranch } : undefined,
    posture,
    approvedProviders: [],
    allowLocalPreviews: true,
    maxConcurrency: library.maxWorkers ?? DEFAULT_WORKER_LIMIT
  };
}

export const teamMode = (scope: RunEnvelope) =>
  scope.posture === 'auto_worktree' ? 'auto' : scope.posture;

export function limits(s: Pick<RunEnvelope, 'maxConcurrency' | 'softBudget'>) {
  return [
    (s.maxConcurrency || '–') + ' at once',
    s.softBudget?.maxWorkers && s.softBudget.maxWorkers + ' total',
    s.softBudget?.maxMinutes && s.softBudget.maxMinutes + ' min'
  ]
    .filter(Boolean)
    .join(' · ');
}
