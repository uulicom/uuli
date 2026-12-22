import { memory } from '@uuli/memory';
import type { AgentCli } from '@uuli/contract';
import { folderDefaults } from '../folder-defaults.ts';
import { roster } from './store.ts';

// Derive scope from the saved conversation on every turn, even after a move.
export async function agentBrief(chat: string, context: string, cli: AgentCli) {
  const { db } = await memory();
  const row = (
    await db.query<{ folder_id: string | null }>(
      'select folder_id from chats where id=$1 and context=$2 and archived_at is null',
      [chat, context]
    )
  ).rows[0];
  if (!row) return;
  const folder = row.folder_id ?? undefined;
  const agent = (await roster(db, folder, [{ cli, mode: 'plan' }])).find(
    (a) => a.id === context.slice(6)
  );
  if (!agent) return;
  const notes = folder ? (await folderDefaults(folder)).agentNotes?.[agent.id] : undefined;
  return [agent.name, agent.summary, agent.instructions, notes].filter(Boolean).join('\n');
}
