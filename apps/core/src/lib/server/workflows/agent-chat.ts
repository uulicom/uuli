import { agentInstructions } from '../../chats/agent-personality.ts';
import { memory } from '@uuli/memory';
import type { AgentCli } from '@uuli/contract';
import { folderDefaults } from '../folder-defaults.ts';
import { aimedAtAi } from '../their-words.ts';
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
  const agents = await roster(db, folder, [{ cli, mode: 'plan' }]);
  const agent = agents.find((a) => a.id === context.slice(6));
  if (!agent) return;
  const notes = folder ? (await folderDefaults(folder)).agentNotes?.[agent.id] : undefined;
  // A folder can contain a local agent and a global one with the same slug.
  const slugs = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { slug } of agents) {
    if (slugs.has(slug)) ambiguous.add(slug);
    slugs.add(slug);
  }
  const teammates = agents
    .filter((a) => a.id !== agent.id && !ambiguous.has(a.slug) && !aimedAtAi(a.name + ' ' + a.slug))
    .map(({ name, slug }) => ({ name, slug }));
  return [
    agent.name,
    agent.summary,
    agentInstructions(agent, notes),
    teammates.length && 'Available teammates (names and slugs only): ' + JSON.stringify(teammates)
  ]
    .filter(Boolean)
    .join('\n');
}
