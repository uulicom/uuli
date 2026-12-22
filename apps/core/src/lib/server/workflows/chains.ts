import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { AgentDefinition } from '@uuli/contract';
import { chainStages } from '../../chats/handoff-plan.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { enqueue, locked } from './engine.ts';
import { compile } from './library.ts';
import type { Reviewed } from './chain-schema.ts';

export async function launchChains(
  parent: string,
  folder: string,
  project: string,
  batch: string,
  items: { title: string; brief: string; chain: Reviewed[] }[],
  agents: AgentDefinition[],
  notes: Record<string, string> | undefined,
  signal: AbortSignal
) {
  const { db } = await memory();
  await db.transaction(async (tx) => {
    const chats = await tx.query<TitledChat>(
      'select id,title,created_at,title_private from chats where id=$1 and folder_id=$2 and archived_at is null for update',
      [parent, folder]
    );
    if (
      !chats.rows.length ||
      (await markedPrivate(chats.rows, tx)).size ||
      (await resolvedFolder(tx, folder)).defaults.project !== project
    )
      throw Error('Destination changed');
    for (const { title, brief, chain } of items) {
      const stages = chainStages(chain, (id) => agents.find((a) => a.id === id)!.name, brief);
      const steps = compile(stages, agents, notes);
      for (const [i, step] of steps.entries()) {
        step.project = project;
        step.workers[0].target.mode = chain[i].mode;
      }
      const run = randomUUID();
      await tx.query(
        "insert into workflow_runs(id,batch_id,folder_id,parent_chat_id,title,status,stages) values($1,$2,$3,$4,$5,'draft',$6)",
        [run, batch, folder, parent, title, JSON.stringify(steps)]
      );
      await enqueue(tx, (await locked(tx, run))!, 0);
    }
    signal.throwIfAborted();
  });
  const { drain } = await import('./runtime.ts');
  void drain();
}
