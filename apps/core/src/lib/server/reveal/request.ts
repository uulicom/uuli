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

// Answer deltas extend the idle deadline. Tool chatter, pings and whitespace do not.
// Keep an absolute ceiling even for a provider that repeats itself indefinitely.
export const STORY_CEILING_MS = 300_000;
export function storyWatch(idleMs: number, parent?: AbortSignal) {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), idleMs);
  return {
    signal: parent ? AbortSignal.any([parent, controller.signal]) : controller.signal,
    event(line: Record<string, unknown>) {
      if (!controller.signal.aborted && revealDelta(line).trim()) {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), idleMs);
      }
    },
    expired: () => controller.signal.aborted && !parent?.aborted,
    close: () => clearTimeout(timer)
  };
}
