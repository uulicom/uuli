import { randomUUID } from 'node:crypto';
import { error } from '@sveltejs/kit';
import type { AccessChoice, AgentDefinition } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { faster, supportsAuto, type ChatProfile } from '../../chats/models.ts';
import { chatChoiceKey, validChoice } from '../chat-models.ts';
import { developerIdentityMatches, folderDefaults, resolvedFolder } from '../folder-defaults.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { branchChoices } from '../live/worktree.ts';
import { addable } from '../live/write-scope.ts';
import { enqueue, locked, type Step } from './engine.ts';
import { compile, launchRevision, sourceFor } from './library.ts';
import { picker, reviewedTicket, selection } from './sources.ts';

const request = picker.pick({ folder: true, project: true }).extend({
  revision: z.string().length(64),
  tasks: z
    .array(
      z.object({
        agentId: z.string().min(1),
        goal: z.string().trim().min(1).max(3000),
        mode: z.enum(['ask', 'plan', 'edits', 'approve', 'auto']),
        workspace: z.enum(['new_worktree', 'shared_worktree', 'attach_pr_or_branch']),
        branch: z.string().min(1).optional(),
        pull: z
          .object({
            title: z.string().max(3000),
            selection: selection.extend({ kind: z.literal('pulls') })
          })
          .optional()
      })
    )
    .min(1)
    .max(16)
});

// Direct user launches have no AI planning turn. Freeze each reviewed assignment
// separately so repeated agents can run concurrently under one parent chat.
export async function launchParallel(
  input: unknown,
  agents: AgentDefinition[],
  profiles: ChatProfile[]
) {
  const parsed = request.safeParse(input);
  if (!parsed.success) error(400);
  const { folder, project, revision, tasks } = parsed.data;
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const { id, defaults } = await resolvedFolder(mem.db, folder);
  if (
    !access?.agent ||
    !access.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    defaults.project !== project
  )
    error(409);
  const root = addable(project, access);
  if (!root.ok || root.kind !== 'code') error(409);
  const grant = defaults.developer;
  const elevate =
    defaults.isolated === true &&
    grant?.scope === 'folder' &&
    !!grant.identity &&
    developerIdentityMatches(grant.identity, id, root.path);
  const notes = (await folderDefaults(folder)).agentNotes;
  if (launchRevision([], agents, notes) !== revision) error(409);
  const branches = tasks.some((t) => t.branch) ? await branchChoices(project) : [];
  const steps: Step[] = [];
  for (const { agentId, goal, mode, workspace, branch, pull } of tasks) {
    const agent = agents.find((a) => a.id === agentId);
    const target = agent?.target;
    const profile = profiles.find(
      (p) => !p.chatOnly && !p.signInId && p.id === target?.profileId && p.cli === target.cli
    );
    if (
      !agent ||
      !target ||
      !profile ||
      !validChoice(profile, { model: target.model ?? '', effort: target.effort ?? '' }) ||
      (faster(mode) && (!elevate || !supportsAuto(profile.cli)))
    )
      error(409);
    if ((workspace === 'attach_pr_or_branch') !== !!(branch || pull) || (branch && pull))
      error(400);
    if (branch && !branches.some((b) => b.ref + '@' + b.sha === branch)) error(409);
    const pin = pull
      ? await reviewedTicket({ folder, project, kind: 'pulls' }, pull.title, pull.selection).catch(
          () => error(409)
        )
      : undefined;
    if (pull && !pin) error(409);
    const [step] = compile(
      [
        {
          id: 'parallel',
          name: agent.name,
          role: agent.role,
          agentId,
          goal,
          briefTemplate: '',
          workspace: { mode: workspace },
          interaction: 'autonomous',
          gate: 'auto',
          parallelism: 'single'
        }
      ],
      agents,
      notes
    );
    const worker = step.workers[0];
    worker.target.mode = mode;
    worker.instructions = [agent.name + ' (' + agent.role + ')', worker.instructions]
      .filter(Boolean)
      .join('\n');
    if (hasToken(goal + '\n' + worker.instructions)) error(400);
    step.project = project;
    if (pin) step.pull = pin;
    if (workspace === 'attach_pr_or_branch') step.workspace.targetRef = pin?.sha ?? branch;
    if (workspace === 'shared_worktree') step.workspace.fromStageId = 'batch';
    steps.push(step);
  }
  const parent = randomUUID(),
    batch = randomUUID();
  const heading = 'Parallel chats · ' + steps[0].goal.replace(/\s+/g, ' ').slice(0, 60);
  await mem.db.transaction(async (tx) => {
    await tx.query('insert into chats(id,title,folder_id) values($1,$2,$3)', [
      parent,
      heading,
      folder
    ]);
    await tx.query(
      "insert into chat_messages(id,chat_id,role,text,others_read) values($1,$2,'uuli',$3,true)",
      [randomUUID(), parent, steps.map((s) => s.name + ' · ' + s.goal).join('\n\n')]
    );
    const lead = steps[0].workers[0].target;
    await tx.query('insert into settings(key,value) values($1,$2)', [
      chatChoiceKey(parent),
      JSON.stringify({
        profile: lead.profileId,
        override: { model: lead.model ?? '', effort: lead.effort ?? '' }
      })
    ]);
    for (const step of steps) {
      const run = randomUUID();
      const title = step.goal.replace(/\s+/g, ' ').slice(0, 80);
      await tx.query(
        "insert into workflow_runs(id,batch_id,folder_id,parent_chat_id,title,status,stages,source_ref) values($1,$2,$3,$4,$5,'draft',$6,$7)",
        [
          run,
          batch,
          folder,
          parent,
          title,
          JSON.stringify([step]),
          JSON.stringify(sourceFor(title, run))
        ]
      );
      await enqueue(tx, (await locked(tx, run))!, 0);
    }
  });
  return { parent, batch };
}
