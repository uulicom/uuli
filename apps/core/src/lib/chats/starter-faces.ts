// These labels also identify past replies when no login can run a starter.
// They carry no instructions, provider target or permission to contact an agent.
export const starterNamesBySlug: Record<string, string> = {
  pm: 'Mira',
  architect: 'Leo',
  builder: 'Byte',
  reviewer: 'Scout'
};

export function starterFaces() {
  return Object.entries(starterNamesBySlug).map(([slug, name]) => ({
    id: 'builtin-' + slug,
    name,
    icon: 'portrait:' + slug
  }));
}
