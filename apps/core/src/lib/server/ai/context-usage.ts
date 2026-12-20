import type { ContextCounts } from '../../chats/context.ts';
import type { LocalCatalog } from './local-catalog.ts';

const claudeIds = {
  system_prompt: 'instructions',
  system_tools: 'tools',
  mcp_tools: 'tools',
  mcp_instructions: 'instructions',
  custom_agents: 'agents',
  skills: 'skills',
  memory_files: 'files',
  messages: 'messages'
} as const;

// Drop paths, tool names and free space before the SDK response reaches the event stream.
export function claudeCounts(rows: unknown) {
  const categories: ContextCounts = {};
  let reserve = 0;
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.tokens) || row.tokens <= 0 || row.isDeferred) continue;
      if (row.kind === 'buffer') reserve += row.tokens;
      if (row.kind !== 'used') continue;
      const key =
        typeof row.id === 'string' && Object.hasOwn(claudeIds, row.id)
          ? claudeIds[row.id as keyof typeof claudeIds]
          : 'other';
      categories[key] = (categories[key] ?? 0) + row.tokens;
    }
  }
  return { categories, reserve };
}

const lookups = new Set([
  'search_memory',
  'read_text',
  'read_day',
  'app_time',
  'list_items',
  'search_chats',
  'read_chat'
]);
type Weights = {
  messages: number;
  background: number;
  instructions: number;
  tools: number;
  memory: number;
  results: number;
};
export type CodexSnapshot = { bytes: Weights; output: number };

// Keep only sizes on a reusable thread. The provider retains the original prefix and
// receives just the new question. Recounting the reconstructed prompt would duplicate it.
export function codexCounts(
  turn: {
    prompt: string;
    system: string;
    schema: string | null;
    backgroundBytes?: number;
    catalog?: Pick<LocalCatalog, 'spec'>;
  },
  previous?: CodexSnapshot,
  question?: string
) {
  const prompt = Buffer.byteLength(turn.prompt);
  const background = Math.min(prompt, turn.backgroundBytes ?? 0);
  const spec = turn.catalog?.spec;
  const bytes: Weights = previous
    ? { ...previous.bytes, messages: previous.bytes.messages + Buffer.byteLength(question ?? '') }
    : {
        messages: prompt - background,
        background,
        instructions: Buffer.byteLength(turn.system) + Buffer.byteLength(turn.schema ?? ''),
        tools: spec
          ? Buffer.byteLength(
              JSON.stringify({ ...spec, tools: spec.tools.filter((t) => !t.deferLoading) })
            )
          : 0,
        memory: 0,
        results: 0
      };
  let output = previous?.output ?? 0;
  return {
    received(tool: string, texts: string[]) {
      for (const text of texts)
        bytes[lookups.has(tool) ? 'memory' : 'results'] += Buffer.byteLength(text);
    },
    snapshot() {
      return { bytes, output };
    },
    estimate(used: unknown, reply: unknown): ContextCounts | undefined {
      if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 1) return;
      const latest =
        typeof reply === 'number' && Number.isSafeInteger(reply) && reply >= 0 && reply <= used
          ? reply
          : 0;
      // Consecutive updates replace this call's output. Never accumulate intermediate model calls.
      output = (previous?.output ?? 0) + latest;
      if (output > used) return;
      const size = Object.values(bytes).reduce((a, b) => a + b, 0);
      // About four UTF-8 bytes per token. Cap estimates at the known total and leave
      // unobserved provider instructions, images and native tools unattributed.
      const rate = Math.min(0.25, (used - output) / Math.max(1, size));
      const categories: ContextCounts = {};
      let other = used - output;
      for (const key of Object.keys(bytes) as (keyof Weights)[]) {
        const tokens = Math.floor(bytes[key] * rate);
        if (tokens) categories[key] = tokens;
        other -= tokens;
      }
      if (output) categories.messages = (categories.messages ?? 0) + output;
      if (other > 0) categories.other = other;
      return categories;
    }
  };
}
