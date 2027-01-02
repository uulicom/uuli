import { isProvider, providers } from './providers.ts';
import type { AgentCli } from '@uuli/contract';

export type ModelChoice = { model: string; effort: string };
export type NativeProvider = {
  [K in AgentCli]: (typeof providers)[K]['supportsNativeWork'] extends true ? K : never;
}[AgentCli];
export const supportsAuto = (cli?: AgentCli): cli is NativeProvider =>
  isProvider(cli) && providers[cli].supportsNativeWork;
export const prettyModelLabel = (s: string) =>
  s === 'xhigh'
    ? 'Extra high'
    : s.startsWith('gpt-')
      ? 'GPT-' + s.slice(4)
      : s.charAt(0).toUpperCase() + s.slice(1);

export const modes = [
  { value: 'plan', label: 'Plan' },
  { value: 'ask', label: 'Ask me' },
  { value: 'edits', label: 'Accept edits' },
  { value: 'approve', label: 'Approve for me' },
  { value: 'auto', label: '🚀 Auto' }
] as const;
export type ChatMode = (typeof modes)[number]['value'];
export const faster = (mode?: ChatMode) =>
  mode === 'auto' || mode === 'approve' || mode === 'edits';
/** Keep a previously saved choice visible without offering new checkout permissions. */
export const chatModes = (commands: boolean, saved?: ChatMode | '') =>
  modes
    .filter((m) => commands || !faster(m.value) || m.value === saved)
    .map((m) =>
      !commands && faster(m.value) ? { ...m, label: m.label + ' (saved)', disabled: true } : m
    );
export type ChatChoice = {
  profile: string;
  override?: ModelChoice;
  mode?: ChatMode;
  autoProject?: string;
};
export type ModeScope = {
  direct?: boolean;
  session?: string;
  folder?: string;
  project?: string;
  downloads: boolean;
};
export type CheckoutSetup = {
  links: string[];
  command?: string;
  cargoTarget?: string;
  docs?: boolean;
  identity?: string;
};
export type FolderDefaults = {
  /** A preferred login for unnamed teammates. This never grants team access. */
  teamLogins?: Record<string, string>;
  teamModels?: Record<string, ModelChoice>;
  mcp?: Record<string, 'read' | 'write' | 'off'>;
  defaultWorkflowId?: string;
  agentNotes?: Record<string, string>;
  maxConcurrentWorkers?: number;
  /** Explicit opt-in for individual ignored files during trusted worktree turns. */
  nativeFiles?: string[];
  checkoutSetup?: CheckoutSetup;
  // Grants without a scope are legacy approvals for one profile only.
  developer?: { scope?: 'folder'; identity: string; connections: string[] };
  inheritDeveloper?: false;
  development?: import('./development.ts').SavedSetup;
  choice?: ChatChoice;
  project?: string;
  isolated?: boolean;
  connectors?: boolean;
};
// Only an explicit confirmation can mint a new grant. The caller has already
// checked the project, checkout and profile against the selected approval.
export function developerApproval(initial: FolderDefaults, fresh: boolean, connections?: string[]) {
  const grant = initial.developer;
  if (fresh) return true;
  if (grant) return { ...grant, connections: connections ?? grant.connections };
}

export interface ModelOption {
  id: string;
  label?: string;
  efforts: string[];
  defaultEffort: string;
}
/** `asOf` is when the provider reported this window. The two can arrive at different times. */
export type PlanWindow = { left: number; asOf: number; resetsAt?: number; expires: number };
export type PlanUsage = { week?: PlanWindow; fiveHours?: PlanWindow; asOf: number };
export interface ChatProfile {
  mark?: import('./provider-marks.ts').ProviderMarkId;
  chatOnly?: boolean;
  /** Full text is off for this profile, so the next request excludes chat history. */
  limited?: boolean;
  usage?: PlanUsage;
  pageAccess?: 'chat' | 'always';
  id: string;
  cli: AgentCli;
  signInId?: string;
  /** A limited request omits previous messages and the selected agent's brief. */
  textLimit?: import('../no-ai.ts').TextLimit;
  label: string;
  discovery?: 'cached' | 'offline' | 'empty' | 'verify' | 'fallback';
  models: ModelOption[];
  defaultReasoning?: string[];
  inherited: ModelChoice;
  saved: ModelChoice;
}
// Fork the picker settings only. Project approvals belong to the source chat.
export function forkChoice(profile: ChatProfile, choice?: ChatChoice | null): ChatChoice {
  return {
    profile: profile.id,
    override: choice?.override,
    ...(supportsAuto(profile.cli) || (profile.cli === 'acp' && !profile.chatOnly)
      ? { mode: choice?.mode ?? 'ask' }
      : {})
  };
}
export function standaloneChoice(profile: ChatProfile, override?: ModelChoice): ChatChoice {
  return {
    profile: profile.id,
    override,
    ...(supportsAuto(profile.cli) || (profile.cli === 'acp' && !profile.chatOnly)
      ? { mode: 'plan' as const }
      : {})
  };
}
export interface ChatModels {
  offer?: {
    identity: string;
    isolated: boolean;
    profile: string;
    project: string;
    connectors?: boolean;
  };
  profiles: ChatProfile[];
  primary: string;
  choice: ChatChoice | null;
}

// Wire identifiers are single arguments. Display labels are never used as IDs.
export const modelId = (value: unknown) =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._:/+@-]{0,119}(?:\[1m\])?$/i.test(value)
    ? value
    : '';
export const effortId = (value: unknown) =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(value) ? value : '';
export function modelLabel(value: unknown) {
  return typeof value === 'string' && value.length <= 100 && !/[\p{C}]/u.test(value)
    ? value.trim() || undefined
    : undefined;
}
export function withPin(
  options: { value: string; label: string }[],
  value?: string,
  offline = false
) {
  if (!value || options.some((o) => o.value === value)) return options;
  return [...options, { value, label: value + (offline ? ' (offline)' : ' (not listed)') }];
}

// A persistent run must start with a choice for one conversation.
export function defaultEfforts(model: ModelOption) {
  return model.efforts.filter((effort) => effort !== 'persistent');
}

export function modelOf(profile: ChatProfile, selection: ModelChoice): ModelOption | undefined {
  const id = selection.model || profile.inherited.model;
  // An ACP session may offer reasoning controls without a model selector.
  if (!id && profile.defaultReasoning?.length)
    return { id: '', efforts: profile.defaultReasoning, defaultEffort: profile.inherited.effort };
  return profile.models.find((m) => m.id === id);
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
