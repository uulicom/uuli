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
