export type FoundProject = {
  name: string;
  path: string;
  providers: string[];
};

export type ProjectSession = {
  provider: string;
  id: string;
  updatedAt: number;
};

export type ProjectDiscovery = {
  status: 'ready' | 'disabled' | 'unavailable';
  projects: FoundProject[];
  manual: string[];
  sessions: ProjectSession[];
};

/** This is an editable draft. The session tool checks permission again on send. */
export function sessionDraft({ provider, id }: ProjectSession) {
  return `Continue my work from ${provider} session ${id}. Use read_ai_session to review where I left off. Summarize the next step and wait for me before making changes.`;
}
