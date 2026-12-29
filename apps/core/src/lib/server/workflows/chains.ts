import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { AgentDefinition } from '@uuli/contract';
import { chainStages } from '../../chats/handoff-plan.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { event, enqueue, locked } from './engine.ts';
import { compile } from './library.ts';
import type { Reviewed } from './chain-schema.ts';

export async function launchChains(
  parent: string,
  folder: string | undefined,
  project: string | undefined,
  batch: string,
  items: { title: string; brief: string; chain: Reviewed[] }[],
  agents: AgentDefinition[],
  notes: Record<string, string> | undefined,
  signal: AbortSignal,
  chatProject = false,
  permissions?: import('../live/worker-grants.ts').WorkerPermissions,
  coordinate = false,
  autonomy?: import('../../chats/autonomy.ts').Autonomy
) {
  const { db } = await memory();
  await db.transaction(async (tx) => {
    const chats = await tx.query<TitledChat>(
      'select id,title,created_at,title_private from chats where id=$1 and folder_id is not distinct from $2 and archived_at is null for update',
      [parent, folder ?? null]
    );
    if (
      !chats.rows.length ||
      (await markedPrivate(chats.rows, tx)).size ||
      (project !== undefined &&
        (chatProject
          ? !(await chatProjectMatches(tx, parent, project))
          : !folder || (await resolvedFolder(tx, folder)).defaults.project !== project))
    )
      throw Error('Destination changed');
    for (const { title, brief, chain } of items) {
      const stages = chainStages(chain, (id) => agents.find((a) => a.id === id)!.name, brief);
      const steps = compile(stages, agents, notes);
      for (const [i, step] of steps.entries()) {
        if (project === undefined) {
          if (
            permissions ||
            chatProject ||
            !step.dependsOn ||
            step.integrate ||
            step.workspace.mode !== 'new_worktree' ||
            chain[i].mode !== 'plan' ||
            step.role === 'build'
          )
            throw Error('Invalid results-only plan');
          step.resultsOnly = true;
        }
        if (coordinate && step.dependsOn) step.coordinate = true;
        step.project = project;
        step.permissions = permissions;
        if (chatProject) step.chatProject = true;
        step.workers[0].target.mode = chain[i].mode;
      }
      const run = randomUUID();
      await tx.query(
        "insert into workflow_runs(id,batch_id,folder_id,parent_chat_id,title,status,stages) values($1,$2,$3,$4,$5,'draft',$6)",
        [run, batch, folder ?? null, parent, title, JSON.stringify(steps)]
      );
      if (autonomy) await event(tx, run, 'autonomy', autonomy);
      await enqueue(tx, (await locked(tx, run))!, 0);
    }
    signal.throwIfAborted();
  });
  const { drain } = await import('./runtime.ts');
  void drain();
}

// A chat may use its own project without inheriting the default folder's grants.
export async function chatProjectMatches(
  tx: import('@uuli/memory').Tx,
  parent: string,
  project: string
) {
  const result = await tx.query(
    `select 1 from settings s join settings p on p.key like 'project-library:%' and p.value->'path'=s.value
 where s.key='chat-project:'||$1 and s.value=to_jsonb($2::text)`,
    [parent, project]
  );
  return !!result.rows.length;
}
