import { standInSchema } from './stand-in.ts';
import { z } from 'zod';
import { offered } from '../../permits/run-access.ts';
import { workerCommand } from '../live/worker-commands.ts';
import { hasToken } from '../gate/stand-ins.ts';
import type { ChatBatch, ChatSelection } from '../../permits/types.ts';

const prefixes = z
  .array(
    z
      .string()
      .min(1)
      .max(120)
      .refine((s) => !!workerCommand(s))
  )
  .min(1)
  .max(12);
export const workerPermissionProposal = z.strictObject({
  autoSave: z.boolean().optional(),
  commands: z.boolean().optional(),
  commandPrefixes: prefixes.optional(),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((s) => !hasToken(s) && !/[\p{Cc}\p{Cf}\u2014]/u.test(s))
    .optional()
});

const mode = z.enum(['plan', 'ask', 'auto', 'approve', 'edits']);
export const workerFields = {
  agentId: z.string().min(1).max(100).optional(),
  provider: z.enum(['claude', 'codex', 'agy', 'acp', 'grok', 'ollama', 'lmstudio']).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  reasoning: z.string().trim().min(1).max(40).optional(),
  mode: mode
    .optional()
    .describe(
      'Omit for named builders to use their saved permission mode. Honor the requested mode. A permission mode never expands the assigned task.'
    )
};
const position = z.number().int().min(1).max(20);
const path = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  after: z.array(position).max(19),
  filesFrom: position.optional(),
  forEach: z
    .strictObject({
      max: z.number().int().min(1).max(16),
      concurrency: z.number().int().min(1).max(16)
    })
    .optional(),
  integrate: z.boolean().optional(),
  revisions: z.number().int().min(0).max(5).optional()
});
const stage = z.strictObject({
  specialist: standInSchema
    .optional()
    .describe(
      'For a missing role, propose a temporary teammate on the current AI. Omit agentId, provider, model and reasoning. Give them a name, specialty, responsibilities and guardrails specific to the user’s request. Portrait is optional.'
    ),
  path: path.optional(),
  ...workerFields,
  role: z.enum(['pm', 'plan', 'build', 'review', 'verify', 'research', 'custom']).optional(),
  goal: z.string().trim().min(1).max(3000),
  workspace: z.enum(['new_worktree', 'shared_worktree']).optional(),
  gate: z.enum(['pause', 'auto']).optional()
});
// Historical launch cards still refer to these shapes for display.
const reviewed = stage
  .omit({ provider: true, model: true, reasoning: true, specialist: true })
  .required()
  .extend({ path: path.optional() });
export type Proposed = z.infer<typeof stage>;
export type Reviewed = z.infer<typeof reviewed>;

// Resolve provider requests to a card-local ID before review.
export type ResolvedStage = Pick<
  Proposed,
  'path' | 'role' | 'goal' | 'workspace' | 'gate' | 'mode'
> & {
  agentId: string;
};

const workerPickSchema = z
  .strictObject({
    cli: workerFields.provider.unwrap(),
    profileId: z.string().min(1),
    model: z.string(),
    effort: z.string()
  })
  .nullable()
  .array();

export function reviewSelection(batch: ChatBatch, selection: unknown): ChatSelection | undefined {
  if (!selection || typeof selection !== 'object') return;
  if (batch.envelope) {
    const value = selection as Partial<ChatSelection>;
    if (
      !value.envelope ||
      !Array.isArray(value.selected) ||
      value.selected.length !== batch.tasks.length ||
      value.selected.some((id, i) => id !== i)
    )
      return;
    const files = value.shareFiles;
    if (
      batch.references?.length
        ? !Array.isArray(files) ||
          files.length > batch.references.length ||
          files.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= batch.references!.length) ||
          new Set(files).size !== files.length
        : files !== undefined
    )
      return;
    const ids = value.taskProfiles;
    let targets: ChatSelection['taskTargets'];
    if (value.taskTargets !== undefined) {
      const picks = workerPickSchema.safeParse(value.taskTargets);
      if (
        ids !== undefined ||
        !picks.success ||
        !batch.workerProfiles ||
        picks.data.length !== batch.tasks.length
      )
        return;
      targets = picks.data;
      for (const [i, task] of batch.tasks.entries()) {
        const pick = targets[i];
        if (task.workerChoice ? !pick || !offered(batch.workerProfiles, pick) : pick !== null)
          return;
      }
    }
    if (!targets && ids === undefined && batch.tasks.some((t) => t.profileChoices?.length)) return;
    if (
      ids !== undefined &&
      (!Array.isArray(ids) ||
        ids.length !== batch.tasks.length ||
        batch.tasks.some(
          (task, i) =>
            typeof ids[i] !== 'string' ||
            !ids[i] ||
            (ids[i] !== task.profileId && !task.profileChoices?.some((p) => p.profileId === ids[i]))
        ))
    )
      return;
    return {
      ...(ids && { taskProfiles: ids }),
      ...(targets && { taskTargets: targets }),
      ...(files && { shareFiles: files }),
      selected: value.selected,
      envelope: value.envelope,
      worktrees: true,
      autoSave: false,
      commands: false
    };
  }
  // Historical cards can be dismissed, but cannot mint new grants.
  return;
}
