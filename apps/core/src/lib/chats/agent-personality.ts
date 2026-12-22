import type { AgentDefinition } from '@uuli/contract';

export const personalityLimit = 2000;

export function defaultPersonality(id?: string) {
  switch (id) {
    case 'builtin-pm':
      return 'Warm, curious and direct. Ask one question at a time. Challenge assumptions with a concrete example.';
    case 'builtin-architect':
      return 'Explain tradeoffs in plain language. Use a small example to explain how the pieces fit.';
    case 'builtin-builder':
      return 'Be practical and concise. Lead with what changed, then give the evidence.';
    case 'builtin-reviewer':
      return 'Be candid and constructive. Explain who is affected and suggest a specific improvement.';
    default:
      return '';
  }
}

// Use the same text in the approval preview and the brief that goes to the agent.
export function agentInstructions(
  agent: Pick<AgentDefinition, 'instructions' | 'personality'>,
  notes?: string
) {
  return [
    agent.instructions,
    agent.personality && 'Communication style only: ' + agent.personality,
    notes
  ]
    .filter(Boolean)
    .join('\n');
}
