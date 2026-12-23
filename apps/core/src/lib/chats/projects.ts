export interface Project {
  id: string;
  name: string;
  path: string;
  pinned: boolean;
  code: boolean;
  icon?: string;
  repoIcon?: string;
}
export type ProjectChat = {
  id: string;
  title: string;
  folder_id: string | null;
  updated_at: string;
  project: string;
  private: boolean;
};
export type Library = {
  projects: Project[];
  chats: ProjectChat[];
  defaults: Record<string, string>;
};
export function projectSlug(s: string) {
  const slug = s
    .trim()
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/.test(slug) ? slug + '-project' : slug;
}
export function projectPath(name: string) {
  return '~/Uuli/Projects/' + projectSlug(name);
}
export function matchesProject(q: string, ...parts: string[]) {
  const haystack = parts.join(' ').toLowerCase();
  return q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((w) => haystack.includes(w));
}

// Older handoffs have no name. Use the visible parent topic, never a run title or brief.
export function handoffName(suggestion?: string, topic?: string) {
  for (const raw of [suggestion, topic]) {
    if (!raw || /[\p{C}\/\\→]|->|^\s*(?:run|task|stage|[a-z]{1,6}-)\s*#?\d/iu.test(raw)) continue;
    const name = raw
      .trim()
      .replace(/^(?:can|could|would) you (?:please )?(?:help me )?/i, '')
      .replace(
        /^(?:please )?(?:build|make|create|design|implement|write) (?:me )?(?:(?:an?|the) )?/i,
        ''
      )
      .replace(/(?:[.!?,;…]|\s)+$/u, '')
      .replace(/\s+/g, ' ');
    if (!projectSlug(name) || /^(?:private chat|new chat|untitled)\b/i.test(name)) continue;
    const short = name.length > 64 ? name.slice(0, 64).replace(/\s+\S*$/, '') : name;
    return short.charAt(0).toUpperCase() + short.slice(1);
  }
  return 'Team project';
}
