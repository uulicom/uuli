import type { Reviewed } from '../server/workflows/chain-schema.ts';
import type { AgentDefinition, StageDefinition } from '@uuli/contract';

export type Assignment = { agentId: string; goal: string };
export function handoffStages(tasks: Assignment[], agents: AgentDefinition[]): StageDefinition[] {
  return withRework(
    tasks.map(({ agentId, goal }, i) => {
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
    })
  );
}

export function chainStages(
  chain: Reviewed[],
  name: (id: string) => string,
  brief = ''
): StageDefinition[] {
  if (chain.some((s) => s.path))
    return chain.map((s, index) => {
      const p = s.path;
      return {
        id: 'chain-' + (index + 1),
        name: p?.name || name(s.agentId),
        agentId: s.agentId,
        role: s.role,
        goal: s.goal,
        interaction: 'autonomous',
        parallelism: 'single',
        gate: s.gate,
        briefTemplate: brief,
        dependsOn: p?.after.map((i) => 'chain-' + i),
        forEach: p?.forEach,
        integrate: p?.integrate,
        revisions: p?.revisions,
        workspace: p?.filesFrom
          ? { mode: 'shared_worktree', fromStageId: 'chain-' + p.filesFrom }
          : { mode: 'new_worktree' }
      };
    });
  return withRework(
    chain.map(({ agentId, role, goal, workspace, gate }, index) => ({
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
    }))
  );
}

function withRework(stages: StageDefinition[]) {
  let builder: string | undefined;
  for (const stage of stages) {
    if (stage.role === 'build') builder = stage.id;
    if (stage.role === 'review' && builder)
      stage.loop = { on: 'blocking_findings', backToStageId: builder, maxLoops: 3 };
  }
  return stages;
}
