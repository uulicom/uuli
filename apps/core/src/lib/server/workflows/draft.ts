import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentDefinition, StageDefinition } from '@uuli/contract';
import { hasToken } from '../gate/stand-ins.ts';

const word = z.string().trim().min(1).max(100);
const step = z.strictObject({
  title: word,
  agent: z.number().int().nonnegative(),
  goal: z.string().trim().min(1).max(3000),
  wait: z.boolean()
});
const plan = z.strictObject({ name: word, steps: z.array(step).min(1).max(20) });
// Providers share a small JSON Schema subset. Enforce length and count bounds locally.
export const draftSchema = z.toJSONSchema(plan, {
  target: 'openapi-3.0',
  override({ jsonSchema }) {
    delete jsonSchema.minimum;
    delete jsonSchema.maximum;
    delete jsonSchema.minItems;
    delete jsonSchema.maxItems;
    delete jsonSchema.minLength;
    delete jsonSchema.maxLength;
  }
});

// A suggestion can assign an existing teammate, never a profile, tool, branch or permission.
export function workflowDraft(value: unknown, team: Pick<AgentDefinition, 'id' | 'role'>[]) {
  const parsed = plan.safeParse(value);
  if (!parsed.success || hasToken(JSON.stringify(parsed.data))) return;
  const { name, steps } = parsed.data;
  const stages: StageDefinition[] = [];
  for (const s of steps) {
    const agent = team[s.agent];
    if (!agent) return;
    stages.push({
      id: randomUUID(),
      name: s.title,
      agentId: agent.id,
      role: agent.role,
      goal: s.goal,
      interaction: 'autonomous',
      gate: s.wait || stages.length === steps.length - 1 ? 'pause' : 'auto',
      workspace: { mode: stages.length ? 'shared_worktree' : 'new_worktree' },
      parallelism: 'single',
      briefTemplate: ''
    });
  }
  return { name, stages };
}
