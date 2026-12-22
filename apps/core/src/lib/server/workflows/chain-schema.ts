import { z } from 'zod';
import { hasToken } from '../gate/stand-ins.ts';
import type { ChatBatch } from '../../permits/types.ts';

const stage = z.strictObject({
  agentId: z.string().min(1).max(100),
  role: z.enum(['pm', 'plan', 'build', 'review', 'verify', 'research', 'custom']).optional(),
  goal: z.string().trim().min(1).max(3000),
  workspace: z.enum(['new_worktree', 'shared_worktree']).optional(),
  gate: z.enum(['pause', 'auto']).optional()
});
export const proposedChain = z.array(stage).min(1).max(20);
const reviewed = stage
  .required()
  .extend({ mode: z.enum(['plan', 'ask', 'auto', 'approve', 'edits']) });
export type Proposed = z.infer<typeof stage>;
export type Reviewed = z.infer<typeof reviewed>;

// The approval can change who does the work, but cannot introduce a new
// provider, an unreviewed step, a checkout path or a permission grant.
export function reviewedChains(batch: ChatBatch, value: unknown, developer: boolean) {
  const parsed = z.array(z.array(reviewed).max(20)).length(batch.tasks.length).safeParse(value);
  if (!parsed.success) return;
  for (const [i, steps] of parsed.data.entries()) {
    if (steps.length !== (batch.tasks[i].chain?.length ?? 0)) return;
    for (const [j, s] of steps.entries()) {
      const agent = batch.specialists?.find((a) => !a.profile && a.id === s.agentId);
      if (
        !agent ||
        hasToken(s.goal) ||
        hasToken(agent.instructions) ||
        (!j && s.workspace !== 'new_worktree')
      )
        return;
      if (
        !['plan', 'ask'].includes(s.mode) &&
        (!developer || batch.developer !== 'isolated' || !agent.preferred)
      )
        return;
    }
  }
  return parsed.data;
}
