import type { AgentDefinition, SpecialistTarget, StageRole } from '@uuli/contract';
import { defaultPersonality } from '../../chats/agent-personality.ts';

const names: Record<string, string> = {
  pm: 'Mira',
  architect: 'Leo',
  builder: 'Byte',
  reviewer: 'Scout'
};

const starters: [string, string, StageRole, string][] = [
  [
    'pm',
    'Product Manager',
    'pm',
    'Ask about the user journey and edge cases. Agree on testable requirements before building.'
  ],
  [
    'architect',
    'Architect',
    'plan',
    'Inspect the existing code and constraints. Plan small changes and independent checks.'
  ],
  [
    'builder',
    'Builder',
    'build',
    'Follow project rules. Implement the agreed scope, add tests and report the checks you ran.'
  ],
  [
    'reviewer',
    'Reviewer',
    'review',
    'Check correctness, permissions, regressions and usability. Separate blockers from suggestions.'
  ]
];

export function starterNames() {
  return starters.map(([slug, role]) => ({ id: 'builtin-' + slug, name: names[slug], role }));
}

export function starterFaces() {
  return starters.map(([slug]) => ({
    id: 'builtin-' + slug,
    name: names[slug],
    icon: 'portrait:' + slug
  }));
}

export function starterAgents(targets: SpecialistTarget[], now: string): AgentDefinition[] {
  if (!targets.length) return [];
  const other = targets.find((t) => t.cli !== targets[0].cli);
  return starters.map(([slug, name, role, instructions]) => ({
    id: 'builtin-' + slug,
    slug,
    name: names[slug],
    role,
    instructions,
    personality: defaultPersonality('builtin-' + slug),
    summary: name,
    icon: 'portrait:' + slug,
    scope: 'global',
    builtin: true,
    createdAt: now,
    updatedAt: now,
    target: {
      ...(role === 'review' && other ? other : targets[0]),
      mode: role === 'build' ? 'auto' : 'plan'
    }
  }));
}
