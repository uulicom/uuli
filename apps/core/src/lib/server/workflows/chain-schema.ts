import { standInSchema } from './stand-in.ts';
import { policySchema } from './policy.ts';
import { chainStages } from '../../chats/handoff-plan.ts';
import { pathProblem } from '../../chats/workflow-paths.ts';
import { z } from 'zod';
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
export const proposedChain = z.array(stage).min(1).max(20);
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

// The approval can change who does the work, but cannot introduce a new
// provider, an unreviewed step, a checkout path or a permission grant.
export function reviewedChains(batch: ChatBatch, value: unknown, developer: boolean) {
  const parsed = z.array(z.array(reviewed).max(20)).length(batch.tasks.length).safeParse(value);
  if (!parsed.success) return;
  for (const [i, steps] of parsed.data.entries()) {
    if (steps.length !== (batch.tasks[i].chain?.length ?? 0)) return;
    if (steps.some((s, j) => !!s.path !== !!batch.tasks[i].chain?.[j].path)) return;
    if (steps.some((s) => s.path) && pathProblem(chainStages(steps, (id) => id))) return;
    for (const [j, s] of steps.entries()) {
      if (
        s.path &&
        (hasToken(s.path.name ?? '') ||
          (s.path.integrate && s.mode === 'plan') ||
          s.workspace !== (s.path.filesFrom ? 'shared_worktree' : 'new_worktree'))
      )
        return;
      const agent = batch.specialists?.find((a) => a.id === s.agentId);
      if (
        !agent ||
        (agent.profile && !agent.spec) ||
        hasToken(s.goal) ||
        hasToken(agent.instructions) ||
        (!j && s.workspace !== 'new_worktree')
      )
        return;
      if (
        !['plan', 'ask'].includes(s.mode) &&
        (!developer || batch.developer !== 'isolated' || !agent.preferred || agent.managedOnly)
      )
        return;
    }
  }
  return parsed.data;
}

export function reviewSelection(batch: ChatBatch, selection: unknown): ChatSelection | undefined {
  if (!selection || typeof selection !== 'object') return;
  const {
    chains,
    selected,
    worktrees,
    commands,
    autoEdits,
    autoCommands,
    autoPreviews,
    starterPackage,
    commandPrefixes,
    autoSave,
    developer,
    briefs,
    specialists,
    overrides,
    gates,
    modes
  } = selection as Partial<ChatSelection>;
  const n = batch.tasks.length;
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > n ||
    new Set(selected).size !== selected.length ||
    selected.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= n) ||
    typeof worktrees !== 'boolean' ||
    typeof commands !== 'boolean' ||
    typeof autoSave !== 'boolean' ||
    (developer !== undefined && typeof developer !== 'boolean') ||
    (developer && (!batch.developer || worktrees)) ||
    (worktrees && !batch.base) ||
    (batch.requiresCopy && !worktrees && !developer) ||
    (batch.requiresCopy &&
      developer &&
      batch.developer === 'direct' &&
      batch.tasks.some((t) => t.preview)) ||
    (!worktrees && !(developer && batch.developer === 'isolated') && (commands || autoSave)) ||
    (commandPrefixes !== undefined && (!commands || !prefixes.safeParse(commandPrefixes).success))
  )
    return;
  if (
    briefs !== undefined &&
    (!Array.isArray(briefs) ||
      briefs.length !== n ||
      briefs.some((v) => typeof v !== 'string' || !v.trim() || v.length > 16000))
  )
    return;
  if (
    specialists !== undefined &&
    (!Array.isArray(specialists) ||
      specialists.length !== n ||
      specialists.some(
        (id) =>
          typeof id !== 'string' ||
          (id && !batch.specialists?.some((a) => a.id === id && !a.specialty))
      ))
  )
    return;
  if (
    overrides !== undefined &&
    (!Array.isArray(overrides) ||
      overrides.length !== n ||
      overrides.some(
        (id, i) =>
          typeof id !== 'string' ||
          (id &&
            (!batch.specialists?.some(
              (a: { id: string; profile?: boolean }) => a.profile && a.id === id
            ) ||
              !batch.specialists?.some(
                (a: { id: string; profile?: boolean }) => !a.profile && a.id === specialists?.[i]
              )))
      ))
  )
    return;
  if (
    gates !== undefined &&
    (!Array.isArray(gates) ||
      gates.length !== n ||
      gates.some((g) => g !== 'pause' && g !== 'auto'))
  )
    return;
  if (
    modes !== undefined &&
    (!Array.isArray(modes) ||
      modes.length !== n ||
      modes.some(
        (m, i) =>
          !['plan', 'ask', 'auto', 'edits', 'approve'].includes(m) ||
          (!developer && !['ask', 'plan'].includes(m)) ||
          (!specialists?.[i] && m !== 'ask') ||
          (!['ask', 'plan'].includes(m) &&
            batch.specialists?.some(
              (a) => a.id === (overrides?.[i] || specialists?.[i]) && a.managedOnly
            ))
      ))
  )
    return;

  const hasChains = batch.tasks.some((t) => t.chain);
  const steps = hasChains ? reviewedChains(batch, chains, !!developer) : undefined;
  // Only a reviewed launch can extend Auto beyond the planner's proposed checks.
  if (
    (autoCommands !== undefined ||
      autoPreviews !== undefined ||
      autoEdits !== undefined ||
      starterPackage !== undefined) &&
    ((autoEdits !== undefined && typeof autoEdits !== 'boolean') ||
      (autoCommands !== undefined && typeof autoCommands !== 'boolean') ||
      (autoPreviews !== undefined &&
        (typeof autoPreviews !== 'boolean' ||
          !autoCommands ||
          selected.some((i) => batch.tasks[i].preview))) ||
      (starterPackage !== undefined &&
        (starterPackage !== true ||
          !(autoSave || autoEdits) ||
          !selected.some((i) => steps?.[i].some((s) => s.mode === 'auto')))) ||
      !developer ||
      batch.developer !== 'isolated' ||
      batch.resultsOnly ||
      !selected.some((i) =>
        batch.tasks[i].chain ? steps?.[i].some((s) => s.mode === 'auto') : modes?.[i] === 'auto'
      ))
  )
    return;
  const combine = steps?.some((chain) => chain.some((s) => s.path?.integrate));
  if (
    batch.resultsOnly &&
    (worktrees ||
      developer ||
      !steps?.length ||
      steps.some((chain) =>
        chain.some(
          (s) =>
            s.mode !== 'plan' ||
            !s.path ||
            s.path.filesFrom ||
            s.path.integrate ||
            s.role === 'build'
        )
      ))
  )
    return;
  if (combine && (selection as ChatSelection).combine !== true) return;
  if (
    hasChains &&
    (!steps ||
      (!batch.resultsOnly && !worktrees && !developer) ||
      (developer && batch.developer !== 'isolated'))
  )
    return;
  if (!hasChains && chains !== undefined) return;
  const policy = policySchema.optional().safeParse((selection as ChatSelection).autonomy);
  if (!policy.success || (policy.data && !steps)) return;
  return {
    ...(policy.data && { autonomy: policy.data }),
    ...(steps ? { chains: steps } : {}),
    ...(combine && { combine }),
    ...((selection as ChatSelection).coordinate === true &&
      steps?.some((c) => c.some((s) => s.path)) && { coordinate: true }),
    ...(modes ? { modes: [...modes] } : {}),
    ...(gates ? { gates: [...gates] } : {}),
    ...(briefs ? { briefs: [...briefs] } : {}),
    ...(specialists ? { specialists: [...specialists] } : {}),
    ...(overrides ? { overrides: [...overrides] } : {}),
    selected: [...selected],
    ...(autoEdits !== undefined && { autoEdits }),
    ...(autoCommands !== undefined && { autoCommands }),
    ...(autoPreviews !== undefined && { autoPreviews }),
    ...(starterPackage && { starterPackage }),
    worktrees,
    commands,
    ...(commandPrefixes && {
      commandPrefixes: [...new Set(commandPrefixes.map((s) => workerCommand(s)!))]
    }),
    autoSave,
    ...(developer ? { developer } : {})
  };
}
