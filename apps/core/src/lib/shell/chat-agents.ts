import type { AgentDefinition } from '@uuli/contract';
import { starterIds } from '#lib/chats/team.ts';
import type { ChatRow } from '#lib/chats/thread.ts';

export type SidebarFace = Pick<AgentDefinition, 'id' | 'name' | 'icon'> & {
  removed?: boolean;
  folderId?: string | null;
};

export function chatFaces(row: ChatRow, faces: ReadonlyMap<string, SidebarFace>) {
  const host = row.context?.startsWith('agent:') ? row.context.slice(6) : row.agentId;
  if (row.private || !host) return [];
  const ids = new Set([host, ...(row.guestIds ?? [])]);
  return [...ids].flatMap((id) => {
    const face = faces.get(id);
    return face && (!face.folderId || face.folderId === row.folder_id) ? [face] : [];
  });
}

// Surface the agents the person has used here most recently, then the starters and the rest.
export function chatStarters(agents: AgentDefinition[], chats: ChatRow[], folder?: string) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const recent = chats.flatMap((c) =>
    !c.private &&
    !c.archived_at &&
    (c.folder_id ?? undefined) === folder &&
    c.context?.startsWith('agent:')
      ? [c.context.slice(6)]
      : []
  );
  return [...new Set([...recent, ...starterIds, ...byId.keys()])].flatMap((id) => {
    const agent = byId.get(id);
    return agent && (!agent.folderId || agent.folderId === folder) ? [agent] : [];
  });
}
