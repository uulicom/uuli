import type { AgentDefinition, WorkflowDefinition } from '@uuli/contract';
import type { ChatProfile, ChatChoice } from './models.ts';
import { supportsAuto } from './models.ts';
import { reviewedMode } from './workflow-ui.ts';
import { starterFaces } from './starter-faces.ts';

export type TeamLibrary = {
  teamRevision?: string;
  agents: AgentDefinition[];
  /** Historical attribution only. Never offered as a selection. */
  removed?: AgentDefinition[];
  profiles: ChatProfile[];
  workflows: (WorkflowDefinition & { revision?: string })[];
  folderWorkflows?: { id: string; name: string; folderId: string; steps: number }[];
  maxWorkers: number;
  defaultWorkflowId?: string;
  project?: string;
  canElevate?: boolean;
  notes?: Record<string, string>;
};

export function limitedGuest(library: TeamLibrary | undefined, guests: AgentDefinition[]) {
  return guests.find((a) =>
    library?.profiles.some((p) => p.id === a.target.profileId && p.limited)
  );
}

/** History only. A saved override, including a retired one, owns its name. */
export function inactiveStarter(
  id: string,
  library?: Pick<TeamLibrary, 'profiles' | 'agents' | 'removed'>
) {
  if (
    !library ||
    library.profiles.length ||
    library.agents.some((a) => a.id === id) ||
    library.removed?.some((a) => a.id === id)
  )
    return;
  return starterFaces().find((face) => face.id === id);
}

export function roleLabel(a: AgentDefinition) {
  if (a.summary && a.summary !== a.instructions) return a.summary;
  return agentRole(a.role);
}

export function agentRole(role: AgentDefinition['role']) {
  return {
    pm: 'Product Manager',
    build: 'Builder',
    plan: 'Architect',
    review: 'Reviewer',
    verify: 'Verifier',
    research: 'Researcher',
    custom: 'Agent'
  }[role];
}

export const displayName = (a: AgentDefinition) => a.name;
export const starterIds = [
  'builtin-pm',
  'builtin-builder',
  'builtin-reviewer',
  'builtin-architect'
];
export const suggestion: Record<string, string[]> = {
  pm: ['Turn ideas into clear plans.', 'Help me plan a feature', 'Turn my notes into a brief'],
  build: ['Build features and fix bugs.', 'Help me fix a bug', 'Build a prototype'],
  review: ['Check changes for issues.', 'Review my changes', 'Find missing test cases'],
  plan: ['Design how the pieces fit.', 'Map out an approach', 'Compare two designs']
};

export function agentChoice(a: AgentDefinition, profile: ChatProfile): ChatChoice {
  const target = a.target;
  return {
    profile: profile.id,
    ...(profile.id === target.profileId
      ? { override: { model: target.model ?? '', effort: target.effort ?? '' } }
      : {}),
    ...(supportsAuto(profile.cli) ? { mode: reviewedMode([target.mode], false) } : {})
  };
}
export function agentsLink(folder: string, tab = 'team', workflow?: string) {
  const query = new URLSearchParams();
  if (folder) query.set('folder', folder);
  if (tab !== 'team') query.set('tab', tab);
  if (workflow !== undefined) query.set('workflow', workflow);
  return '/agents' + (query.size ? '?' + query : '');
}
export function missingAgents(
  stage: WorkflowDefinition['stages'][number],
  agents: AgentDefinition[]
) {
  const ids = stage.agentIds ?? (stage.agentId ? [stage.agentId] : []);
  return ids.filter((id) => !agents.some((a) => a.id === id));
}
export function participants(w: Pick<WorkflowDefinition, 'stages'>, agents: AgentDefinition[]) {
  const ids = new Set(w.stages.flatMap((s) => s.agentIds ?? (s.agentId ? [s.agentId] : [])));
  return [...ids].flatMap((id) => agents.filter((a) => a.id === id));
}
