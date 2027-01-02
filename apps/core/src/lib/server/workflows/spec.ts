import type { AgentDefinition, SpecialistTarget } from '@uuli/contract';
import type { ChatProfile, ModelChoice } from '../../chats/models.ts';
import { defaultEfforts, faster, reasoningOf, supportsAuto } from '../../chats/models.ts';
import { AI_NAME } from '../../chats/progress.ts';
import type { WorkerSpec, WorkerProfile } from '../../permits/types.ts';
import { validChoice, workerEffort } from '../chat-models.ts';
import type { Proposed } from './chain-schema.ts';

// Only public model choices belong on worker cards. Never expose the profile ID.
export function workerSpec(
  id: string | null | undefined,
  target?: SpecialistTarget
): WorkerSpec | undefined {
  if (id === 'inline-integration' || (id && !id.startsWith('inline-')) || !target?.cli) return;
  return publicModel(target);
}

export function publicModel(target?: SpecialistTarget): WorkerSpec | undefined {
  if (!target?.cli) return;
  return {
    provider: target.cli,
    model: target.model || undefined,
    reasoning: target.effort || undefined,
    mode: target.mode ?? 'ask'
  };
}

export function addProfile(agents: AgentDefinition[], target: SpecialistTarget) {
  const id = 'inline-' + agents.length;
  agents.push({
    id,
    name: AI_NAME[target.cli],
    slug: 'inline',
    role: 'custom',
    icon: 'layers',
    summary: '',
    instructions: '',
    scope: 'global',
    createdAt: '',
    updatedAt: '',
    target
  });
  return id;
}

export type RequestedWorker = Pick<
  Proposed,
  'agentId' | 'provider' | 'model' | 'reasoning' | 'mode'
>;

// Resolve the same explicit model or each login's own defaults for review.
export function workerTargets(
  { provider, model, reasoning, mode }: RequestedWorker,
  profiles: ChatProfile[],
  defaults?: Record<string, ModelChoice>
) {
  const targets: SpecialistTarget[] = [];
  if (!provider) return targets;
  const local = provider !== 'acp' && !supportsAuto(provider);
  for (const profile of profiles) {
    if (
      profile.cli !== provider ||
      profile.chatOnly ||
      profile.signInId ||
      profile.limited ||
      profile.textLimit
    )
      continue;
    if (
      local &&
      !profile.models.length &&
      !model &&
      !defaults?.[profile.id]?.model &&
      !profile.saved.model &&
      !profile.inherited.model
    )
      continue;
    const folder = defaults?.[profile.id];
    const preferred = folder?.model || profile.saved.model;
    const level = reasoning ?? (!model || model === preferred ? folder?.effort : undefined);
    const choice = validChoice(profile, {
      model: model ?? preferred,
      effort: level || (model || folder?.model ? '' : profile.saved.effort)
    });
    if (!choice || choice.effort === 'persistent') continue;
    const target: SpecialistTarget = {
      cli: provider,
      profileId: profile.id,
      model: choice.model || profile.inherited.model,
      effort: choice.effort || workerEffort(profile, choice) || reasoningOf(profile, choice),
      mode: mode ?? 'ask'
    };
    if (
      target.effort === 'persistent' ||
      !validChoice(profile, { model: target.model, effort: target.effort })
    )
      continue;
    targets.push(target);
  }
  return targets;
}

// Share one catalog per review. Only send public options, with worker defaults
// resolved on this Mac. Usage, sign-in details and grants stay out of the card.
export function workerCatalog(
  profiles: ChatProfile[],
  defaults?: Record<string, ModelChoice>
): WorkerProfile[] {
  return profiles.flatMap((p) => {
    const [base] = workerTargets({ provider: p.cli }, [p], defaults);
    if (!base) return [];
    return [
      {
        cli: p.cli,
        profileId: p.id,
        label: p.label,
        model: base.model ?? '',
        effort: base.effort ?? '',
        models: p.models.map((m) => {
          const choice = { model: m.id, effort: '' };
          const efforts = defaultEfforts(m);
          const preferred = workerEffort(p, choice) || reasoningOf(p, choice);
          return {
            id: m.id,
            label: m.label,
            efforts,
            defaultEffort: efforts.includes(preferred) ? preferred : ''
          };
        })
      }
    ];
  });
}

const modeProblem =
  'This mode needs Developer Mode for the project. Choose Ask or Plan, or enable Developer Mode in folder settings.';

export function resolveWorker(
  requested: RequestedWorker,
  profiles: ChatProfile[],
  agents: AgentDefinition[],
  developer: boolean,
  defaults?: Record<string, ModelChoice>
): { agentId?: string; problem?: string } {
  const { agentId, provider, model, reasoning, mode } = requested;

  if (!provider) {
    if (model || reasoning || (mode && !agentId))
      return { problem: 'Specify a provider to choose a model, reasoning level or mode.' };
    if (agentId && (agentId.startsWith('inline-') || !agents.some((a) => a.id === agentId)))
      return {
        problem: 'Choose a saved agent available in this folder or specify a connected provider.'
      };
    const saved = agents.find((a) => a.id === agentId);
    if (faster(mode) && !developer) return { problem: modeProblem };
    if (
      saved &&
      mode &&
      !supportsAuto(saved.target.cli) &&
      !(saved.target.cli === 'acp' && !faster(mode))
    )
      return { problem: 'Omit mode to use this agent’s provider defaults.' };
    return { agentId };
  }
  if (agentId) return { problem: 'Choose either an agentId or a provider for each worker.' };
  const name = AI_NAME[provider];
  const connected = profiles.filter(
    (p) => p.cli === provider && !p.chatOnly && !p.signInId && !p.limited
  );
  if (!connected.length)
    return {
      problem: supportsAuto(provider)
        ? `Sign in to ${name} in Settings > Your AI and allow full text before proposing this handoff.`
        : `Connect ${name} in Settings > Your AI and load a model before proposing this handoff.`
    };
  if (faster(mode) && !developer) return { problem: modeProblem };
  if (
    provider === 'acp' &&
    connected.filter((p) => !model || p.models.some((m) => m.id === model)).length > 1
  )
    return { problem: 'Several ACP connections match. Choose a saved agent or a specific model.' };
  if (provider === 'acp' && faster(mode)) return { problem: 'Use Ask or Plan with ACP agents.' };
  const local = provider !== 'acp' && !supportsAuto(provider);
  if (local && mode && mode !== 'ask')
    return { problem: `${name} uses its default mode. Omit mode for this worker.` };
  for (const target of workerTargets(requested, connected, defaults)) {
    const match = agents.find(
      (a) =>
        a.id.startsWith('inline-') &&
        a.target.cli === target.cli &&
        a.target.profileId === target.profileId &&
        a.target.model === target.model &&
        a.target.effort === target.effort &&
        a.target.mode === target.mode
    );
    return { agentId: match?.id ?? addProfile(agents, target) };
  }
  if (local && !connected.some((p) => p.models.length))
    return { problem: `Start ${name} and load a model before proposing this handoff.` };
  return {
    problem: `Uuli couldn’t validate this ${name} model or reasoning level. Check the ID or refresh models.`
  };
}
