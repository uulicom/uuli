import type { Reviewed } from '../server/workflows/chain-schema.ts';
import type { AgentDefinition, StageDefinition } from '@uuli/contract';

export type Assignment = { agentId: string; goal: string };
export function handoffStages(tasks: Assignment[], agents: AgentDefinition[]): StageDefinition[] {
  return tasks.map(({ agentId, goal }, i) => {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) throw new Error('Agent unavailable');
    return {
      id: 'step-' + (i + 1),
      name: agent.name,
      agentId,
      role: agent.role,
      goal,
      interaction: 'autonomous',
      parallelism: 'single',
      gate: i === tasks.length - 1 ? 'pause' : 'auto',
      workspace: i ? { mode: 'shared_worktree' } : { mode: 'new_worktree' },
      briefTemplate: ''
    };
  });
}

export function chainStages(
  chain: Reviewed[],
  name: (id: string) => string,
  brief = ''
): StageDefinition[] {
  return chain.map(({ agentId, role, goal, workspace, gate }, index) => ({
    id: 'chain-' + (index + 1),
    name: name(agentId),
    agentId,
    role,
    goal,
    gate,
    workspace: { mode: workspace },
    interaction: 'autonomous',
    parallelism: 'single',
    briefTemplate: brief
  }));
}
