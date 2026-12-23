import type { AgentChoice } from '@uuli/contract';

// The story is optional. Keep enough time for citations, without stacking long provider waits.
export const STORY_MS = 90_000;

export function revealEffort(agent: AgentChoice) {
  return agent.cli === 'claude' || agent.cli === 'codex' ? 'low' : undefined;
}

// The Codex driver emits deltas only for the active structured answer. Ignore reasoning and tools.
export function revealDelta(event: Record<string, unknown>): string {
  if (
    event.type === 'item.updated' &&
    (event.item as { type?: unknown } | undefined)?.type === 'agent_message' &&
    typeof event.delta === 'string'
  )
    return event.delta;
  const d = (event.event as { delta?: { partial_json?: unknown } } | undefined)?.delta;
  return typeof d?.partial_json === 'string' ? d.partial_json : '';
}
