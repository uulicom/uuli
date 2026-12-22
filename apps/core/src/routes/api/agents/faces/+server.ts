import { memory } from '@uuli/memory';
import { json } from '@sveltejs/kit';
import { agentRole } from '#lib/chats/team.ts';
import { starterFaces, starterNames } from '#lib/server/workflows/builtins.ts';
import type { SidebarFace } from '#lib/shell/chat-agents.ts';

// One local lookup across folders. The sidebar needs no prompts, profiles or workflow plans.
export async function GET(event?: { url: URL }) {
  const { db } = await memory();
  if (event?.url.searchParams.has('palette')) {
    // Keep retired agents for historical chat portraits only. Do not load images or prompts to search names.
    const { rows } = await db.query<{
      id: string;
      name: string;
      role: import('@uuli/contract').AgentDefinition['role'];
      label: string | null;
      folderId: string | null;
      removed: boolean;
    }>(
      `select id,name,role,case when summary<>instructions then left(summary,100) end as label,
      folder_id as "folderId",deleted_at is not null as removed from agents order by name`
    );
    const saved = new Set(rows.map((a) => a.id));
    return json(
      [
        ...starterNames().filter((a) => !saved.has(a.id)),
        ...rows
          .filter((a) => !a.removed)
          .map((a) => ({
            id: a.id,
            name: a.name,
            role: a.label || agentRole(a.role),
            folderId: a.folderId
          }))
      ],
      { headers: { 'cache-control': 'no-store' } }
    );
  }
  const { rows } = await db.query<SidebarFace>(
    'select id, name, icon, folder_id as "folderId", deleted_at is not null as removed from agents order by name'
  );
  const faces = event?.url.searchParams.has('rail')
    ? rows
    : rows.map(({ id, name, icon, folderId }) => ({ id, name, icon, folderId }));
  return json([...starterFaces(), ...faces], { headers: { 'cache-control': 'no-store' } });
}
