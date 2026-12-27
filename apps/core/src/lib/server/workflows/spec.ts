import type { AgentDefinition, SpecialistTarget } from '@uuli/contract';
import type { ChatProfile } from '../../chats/models.ts';
import { faster, reasoningOf, supportsAuto } from '../../chats/models.ts';
import { AI_NAME } from '../../chats/progress.ts';
import type { WorkerSpec } from '../../permits/types.ts';
import { validChoice, workerEffort } from '../chat-models.ts';
import type { Proposed } from './chain-schema.ts';

// Only public model choices belong on worker cards. Never expose the profile ID.
export function workerSpec(
  id: string | null | undefined,
  target?: SpecialistTarget
): WorkerSpec | undefined {
  if ((id && !id.startsWith('inline-')) || !target?.cli) return;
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

const modeProblem =
  'This mode needs Developer Mode for the project. Choose Ask or Plan, or enable Developer Mode in folder settings.';

export function resolveWorker(
  requested: RequestedWorker,
  profiles: ChatProfile[],
  agents: AgentDefinition[],
  developer: boolean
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
  for (const profile of connected) {
    if (local && !profile.models.length) continue;
    const choice = validChoice(profile, {
      model: model ?? profile.saved.model,
      effort: reasoning ?? (model ? '' : profile.saved.effort)
    });
    if (!choice || choice.effort === 'persistent') continue;
    const target: SpecialistTarget = {
      cli: provider,
      profileId: profile.id,
      model: choice.model || profile.inherited.model,
      effort: reasoning || workerEffort(profile, choice) || reasoningOf(profile, choice),
      mode: mode ?? 'ask'
    };
    if (!validChoice(profile, { model: target.model, effort: target.effort })) continue;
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
    problem: `Choose an available ${name} model and reasoning level from the chat model picker.`
  };
}
