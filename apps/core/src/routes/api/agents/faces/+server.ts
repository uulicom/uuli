import { memory } from '@uuli/memory';
import { json } from '@sveltejs/kit';
import { starterFaces } from '#lib/server/workflows/builtins.ts';
import type { SidebarFace } from '#lib/shell/chat-agents.ts';

// One local lookup across folders. The sidebar needs no prompts, profiles or workflow plans.
export async function GET() {
  const { db } = await memory();
  const { rows } = await db.query<SidebarFace>(
    'select id, name, icon, folder_id as "folderId" from agents'
  );
  return json([...starterFaces(), ...rows], { headers: { 'cache-control': 'no-store' } });
}
