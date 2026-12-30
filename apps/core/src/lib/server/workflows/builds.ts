import { z } from 'zod';
import { normalizeSlices, planIssue } from '../../chats/build-plan.ts';
import { hasToken } from '../gate/stand-ins.ts';

const identifier = z.string().regex(/^[\w-]{1,80}$/);
const lines = z.array(z.string().trim().min(1).max(500)).max(30);
export const buildSlices = z
  .array(
    z
      .object({
        id: identifier,
        title: z.string().trim().min(1).max(120),
        brief: z.string().trim().min(1).max(4000),
        agentId: identifier.optional(),
        scopePaths: lines.optional(),
        acceptanceCriteria: lines.optional(),
        wave: z.number().int().min(1).max(16).optional()
      })
      .strict()
  )
  .min(2)
  .max(16)
  .refine((slices) => !planIssue(slices) && !hasToken(JSON.stringify(slices)));

export function parseBuilds(value: unknown) {
  if (!Array.isArray(value) || value.length > 16) return;
  if (!value.length) return [];
  const parsed = buildSlices.safeParse(normalizeSlices(value));
  if (parsed.success) return parsed.data;
}

// Resolve dependencies from durable run state. A paused sign-off, failure or
// cancellation cannot silently unlock dependent work. Scope by split, since
// several unrelated initiatives may have the same launch batch.
export const waitingWave = `(select min(prior.build_wave) from workflow_runs prior
  where prior.initiative_id=r.initiative_id and prior.build_wave<r.build_wave
  and prior.status<>'completed')`;

export function collaborationPrompt(next?: import('./store-types.ts').Step) {
  const instruction =
    'Discuss the stage goal with me. Record the spec with report_handoff and request approval with escalate_to_user when ready.';
  if (next?.role !== 'build' || next.workspace.mode !== 'new_worktree' || next.pull)
    return instruction + ' Omit builds for this stage.';
  return (
    instruction +
    ' The next stage is an isolated build. Propose 2 to 16 builds only when the work can be split. Give each a unique id, title, self-contained brief, disjoint file or module boundaries in scopePaths, and concrete acceptanceCriteria a builder and reviewer can verify independently. Use wave 1 for all independent slices. For a shared contract put types, schema and migrations in wave 1 and dependent vertical slices in wave 2. Leave agentId unset for the configured builder. Only the user can launch a plan.'
  );
}
