// The local core validates both incoming drafts and stored drafts. The page imports only the type.
import { SOURCE_KINDS, type AccessChoice } from '@uuli/contract';
import { z } from 'zod';
import { loginKey, NO_AI } from './agent-pick.ts';

const flag = z.boolean();
const mode = z.enum(['connected', 'balanced', 'private']);
const path = z.string().min(1).max(4096);
const agent = z.object({
  cli: z.enum(['claude', 'codex', 'grok', 'agy', 'ollama', 'lmstudio']),
  profileDir: path.optional(),
  model: z.string().max(256).optional()
});

// Only switches the first run can set. Never restore a system grant from a saved answer.
const choice = z.object({
  agent: agent.optional(),
  privateMode: flag.optional(),
  sources: z.partialRecord(z.enum(SOURCE_KINDS), flag),
  folders: z.array(path),
  photos: flag.optional(),
  deep: z.object({
    documents: flag,
    searches: flag,
    aiPrompts: flag,
    fullDisk: z.boolean().transform(() => false),
    messages: flag.optional(),
    calendar: flag.optional(),
    mail: flag.optional(),
    aiTurns: flag.optional(),
    mailAttachments: flag.optional()
  }),
  agentTools: flag.optional(),
  aiReadsText: flag.optional(),
  aiSaves: flag.optional(),
  pillSees: flag.optional(),
  pillMaskText: flag.optional(),
  pillWarmText: flag.optional(),
  liveReads: flag.optional(),
  liveWrites: flag.optional(),
  liveCalendar: flag.optional(),
  liveInstalls: flag.optional()
});

export const setupDraft = z
  .object({
    version: z.literal(1),
    screen: z.enum(['landing', 'ask', 'folders', 'ready', 'access', 'connect']),
    mode: mode.optional(),
    preview: mode.optional(),
    agentKey: z.string().max(4110).optional(),
    scanning: flag.optional(),
    muted: flag,
    daily: flag.optional(),
    telemetry: flag.optional(),
    askDetail: z.enum(['disk', 'skip']).nullable(),
    answer: z.object({ yes: flag }).nullable(),
    asksFolders: flag,
    allowing: flag,
    noteDay: flag,
    pending: choice.nullable(),
    guardOn: z.record(z.string().max(128), flag),
    pickedOn: z.enum(['ready', 'access']),
    picks: z.object({ text: flag, names: flag, files: flag, sort: flag }).optional()
  })
  .refine((d) => {
    if (
      d.scanning &&
      (!d.pending ||
        d.screen !== (d.pending.agent ? 'connect' : d.pickedOn) ||
        (d.pending.agent && !d.picks))
    )
      return false;
    if (d.screen === 'landing') return d.mode !== 'private' && !d.pending;
    if (!d.mode || !d.agentKey) return false;
    if (
      d.mode === 'private'
        ? d.agentKey !== NO_AI
        : !/^(claude|codex|grok|agy|ollama|lmstudio)\|/.test(d.agentKey)
    )
      return false;
    if (d.screen === 'folders' && (!d.asksFolders || !d.answer)) return false;
    if (d.screen === 'access' && !d.pending) return false;
    if (d.screen === 'connect' && !d.pending?.agent) return false;
    if (d.pending) {
      const a = d.pending.agent;
      if ((a ? loginKey(a.cli, a.profileDir) : NO_AI) !== d.agentKey) return false;
      if (!!d.pending.privateMode !== (d.mode === 'private')) return false;
    }
    return true;
  });

export type SetupDraft = Omit<z.infer<typeof setupDraft>, 'pending'> & {
  pending: AccessChoice | null;
};

/** Keep version 1 compatible. Older permission pages resume on the review step.
 * A live permission check belongs only to the window where Go was pressed. */
export function resumeScreen(draft: SetupDraft) {
  if (draft.scanning) return 'run';
  if (draft.screen === 'landing' || draft.screen === 'access') return draft.screen;
  return 'ready';
}
