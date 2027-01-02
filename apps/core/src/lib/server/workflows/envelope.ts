import { z } from 'zod';
import { WorkflowError } from './errors.ts';
export const modes = ['plan', 'ask', 'auto'] as const;
export type Mode = (typeof modes)[number];
export const envelopeSchema = z.object({
  version: z.number().int().positive(),
  project: z.object({ path: z.string().min(1), baseBranch: z.string().min(1) }).optional(),
  posture: z.enum(['plan', 'ask', 'auto_worktree']),
  autoForAll: z.literal(true).optional(),
  // Absent on older approvals. Never infer network access from a stored posture.
  allowPackageInstalls: z.boolean().optional(),
  allowDependencySetup: z.literal(true).optional(),
  // A saved agent may use a different login from future unnamed workers.
  workerLogins: z.record(z.string(), z.string().min(1)).optional(),
  approvedProviders: z
    .array(z.object({ cli: z.string().min(1), profileId: z.string().min(1) }))
    .min(1),
  allowLocalPreviews: z.boolean(),
  maxConcurrency: z.number().int().min(1).max(16),
  softBudget: z
    .object({
      maxWorkers: z.number().int().min(1).max(100).optional(),
      maxMinutes: z.number().int().min(1).max(1440).optional()
    })
    .optional()
});
export type RunEnvelope = z.infer<typeof envelopeSchema>;
export const ceiling = (scope: RunEnvelope): Mode =>
  scope.posture === 'auto_worktree' ? 'auto' : scope.posture;
export function assignmentMode(
  scope: RunEnvelope,
  requested: Mode = ceiling(scope),
  automatic = true
) {
  if (automatic && scope.autoForAll && scope.posture === 'auto_worktree' && requested === 'ask')
    return 'auto';
  return modes[Math.min(modes.indexOf(requested), modes.indexOf(ceiling(scope)))];
}
export const allows = (scope: RunEnvelope, target: { cli: string; profileId?: string }) =>
  scope.approvedProviders.some((p) => p.cli === target.cli && p.profileId === target.profileId);
export function requireScope(
  scope: RunEnvelope | undefined,
  target: { cli: string; profileId?: string; mode?: string },
  total: number,
  started: number,
  now = Date.now()
) {
  if (!scope) throw new WorkflowError('envelope_missing');
  if (!allows(scope, target))
    throw new WorkflowError('permission_denied', 'That AI profile isn’t approved for this team.');
  const { maxWorkers, maxMinutes } = scope.softBudget ?? {};
  const mode = target.mode ?? ceiling(scope);
  if (
    !modes.includes(mode as Mode) ||
    modes.indexOf(mode as Mode) > modes.indexOf(ceiling(scope)) ||
    (mode !== 'plan' && !scope.project) ||
    (maxWorkers && total > maxWorkers) ||
    (maxMinutes && now - started >= maxMinutes * 60000)
  )
    throw new WorkflowError('envelope_exceeded');
}
export function reviewEnvelope(
  raw: unknown,
  proposal: RunEnvelope,
  providers: RunEnvelope['approvedProviders'],
  auto: boolean
) {
  const scope = envelopeSchema.parse(raw);
  if (
    scope.version !== proposal.version ||
    scope.project?.path !== proposal.project?.path ||
    scope.project?.baseBranch !== proposal.project?.baseBranch ||
    (!scope.project && scope.posture !== 'plan') ||
    (!auto && scope.posture === 'auto_worktree') ||
    scope.allowDependencySetup !== undefined ||
    (scope.allowLocalPreviews && (!scope.project || scope.posture === 'plan')) ||
    ((scope.autoForAll || scope.allowPackageInstalls !== undefined) &&
      scope.posture !== 'auto_worktree') ||
    Object.entries(scope.workerLogins ?? {}).some(
      ([cli, profileId]) => !allows(scope, { cli, profileId })
    ) ||
    scope.approvedProviders.some((p) => !allows({ ...scope, approvedProviders: providers }, p))
  )
    throw new WorkflowError('permission_denied');
  return scope;
}
