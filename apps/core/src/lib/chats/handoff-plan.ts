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
