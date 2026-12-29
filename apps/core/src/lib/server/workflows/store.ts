import { randomUUID } from 'node:crypto';
import type { AgentDefinition, SpecialistTarget, StageDefinition } from '@uuli/contract';
import type { Db, Tx } from '@uuli/memory';

import { receipt } from './receipt.ts';
import { starterAgents } from './builtins.ts';

export async function roster(db: Tx, folder: string | undefined, targets: SpecialistTarget[]) {
  return (await teamRoster(db, folder, targets)).agents;
}

export async function teamRoster(db: Tx, folder: string | undefined, targets: SpecialistTarget[]) {
  const saved = await db.query<AgentDefinition & { removed: boolean }>(
    `select deleted_at is not null as removed,id,name,slug,role,icon,summary,instructions,personality,connections,target,scope,builtin,
       folder_id as "folderId",created_at as "createdAt",updated_at as "updatedAt"
     from agents where scope='global' or folder_id=$1 order by name`,
    [folder ?? null]
  );
  const agents: AgentDefinition[] = [];
  const removed: AgentDefinition[] = [];
  for (const { removed: retired, ...agent } of saved.rows) (retired ? removed : agents).push(agent);
  // A hidden starter still overrides its virtual definition.
  return {
    removed,
    agents: [
      ...starterAgents(targets, new Date().toISOString()).filter(
        (a) => !saved.rows.some((s) => s.id === a.id)
      ),
      ...agents
    ]
  };
}

export interface Handoff {
  choice: import('../../chats/models.ts').ChatChoice;
  parentProfile: string;
  preview?: boolean;
  shared?: { task: string; branch: string; folder: string };
  path?: string;
  folderProject?: string;
  developer?: { identity: string; isolated: boolean };
  base?: 'head' | 'local' | 'main';
  connectors?: boolean | null;
}
