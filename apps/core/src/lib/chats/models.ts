import type { AgentCli } from '@uuli/contract';

export type ModelChoice = { model: string; effort: string };
export type ChatChoice = { profile: string; override?: ModelChoice };
export type FolderDefaults = {
  choice?: ChatChoice;
  project?: string;
  isolated?: boolean;
  connectors?: boolean;
};
export interface ModelOption {
  id: string;
  efforts: string[];
  defaultEffort: string;
}
export interface ChatProfile {
  pageAccess?: 'chat' | 'always';
  id: string;
  cli: AgentCli;
  signInId?: string;
  label: string;
  models: ModelOption[];
  inherited: ModelChoice;
  saved: ModelChoice;
}
export interface ChatModels {
  profiles: ChatProfile[];
  primary: string;
  choice: ChatChoice | null;
}

// A persistent run must start with a choice for one conversation.
export function defaultEfforts(model: ModelOption) {
  return model.efforts.filter((effort) => effort !== 'persistent');
}

export function modelOf(profile: ChatProfile, selection: ModelChoice) {
  return profile.models.find((m) => m.id === (selection.model || profile.inherited.model));
}

export function reasoningOf(profile: ChatProfile, selection: ModelChoice) {
  const model = modelOf(profile, selection);
  if (selection.effort) return selection.effort;
  const inherited = profile.inherited.effort;
  if (
    (!selection.model || selection.model === profile.inherited.model) &&
    inherited &&
    (!model || model.efforts.includes(inherited))
  )
    return inherited;
  return model?.defaultEffort ?? '';
}
