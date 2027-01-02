import { randomUUID } from 'node:crypto';
import { error } from '@sveltejs/kit';
import type { AccessChoice, AgentDefinition } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import { z } from 'zod';
import { faster, supportsAuto, type ChatProfile } from '../../chats/models.ts';
import { chatChoiceKey, validChoice } from '../chat-models.ts';
import { folderDefaults, resolvedFolder } from '../folder-defaults.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { envelopeSchema, allows, ceiling } from './envelope.ts';
import { envelopePermissions } from '../live/worker-grants.ts';
import { addable } from '../live/write-scope.ts';
import type { Step } from './store-types.ts';
import {
  compile,
  launchRevision,
  sourceFor,
  presetScope,
  checkBases,
  approvedProfiles,
  playbook
} from './library.ts';
import { picker, reviewedTicket, selection, preparePull } from './sources.ts';

const request = picker.pick({ folder: true, project: true }).extend({
  revision: z.string().length(64),
  envelope: envelopeSchema,
  branch: z.string().min(1).max(500).optional(),
  pull: z
    .object({
      title: z.string().max(3000),
      selection: selection.extend({ kind: z.literal('pulls') })
    })
    .optional(),
  tasks: z
    .array(
      z
        .object({
          agentId: z.string().min(1),
          goal: z.string().trim().min(1).max(3000),
          mode: z.enum(['ask', 'plan', 'auto'])
        })
        .strict()
    )
    .min(1)
    .max(16)
});
// Keep every assignment distinct, even when the same agent is listed twice.
// One parent coordinates them inside one approved project and branch.
export async function launchParallel(
  input: unknown,
  agents: AgentDefinition[],
  profiles: ChatProfile[]
) {
  if (!available('team-git'))
    error(409, 'This computer supports Plan teams without project changes.');
  const parsed = request.safeParse(input);
  if (!parsed.success) error(400);
  const { folder, project, revision, tasks, branch, pull } = parsed.data;
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const { defaults } = await resolvedFolder(mem.db, folder);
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
  const notes = (await folderDefaults(folder)).agentNotes;
  if (launchRevision([], agents, notes) !== revision) error(409);
  if (branch && pull) error(400);
  await checkBases(project, [branch]);
  const pin = pull
    ? await reviewedTicket({ folder, project, kind: 'pulls' }, pull.title, pull.selection).catch(
        () => error(409)
      )
    : undefined;
  if (pull && !pin) error(409);
  const { envelope, folders } = await presetScope(
    parsed.data.envelope,
    folder,
    project,
    branch ?? pin?.sha ?? 'HEAD',
    approvedProfiles(profiles),
    access
  );
  const steps: Step[] = [];
  for (const { agentId, goal, mode } of tasks) {
    const agent = agents.find((a) => a.id === agentId);
    const target = agent?.target;
    const profile = profiles.find(
      (p) => !p.chatOnly && !p.signInId && p.id === target?.profileId && p.cli === target.cli
    );
    if (
      !agent ||
      !target ||
      !profile ||
      target.effort === 'persistent' ||
      !validChoice(profile, { model: target.model ?? '', effort: target.effort ?? '' }, true) ||
      !allows(envelope, target) ||
      (mode !== 'plan' && ceiling(envelope) === 'plan') ||
      (faster(mode) && (ceiling(envelope) !== 'auto' || !supportsAuto(profile.cli)))
    )
      error(409);
    const [step] = compile(
      [
        {
          id: 'parallel-' + (steps.length + 1),
          name: agent.name,
          role: agent.role,
          agentId,
          goal,
          briefTemplate: '',
          workspace: { mode: 'new_worktree' },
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
    step.project = root.path;
    if (pin) step.pull = pin;
    steps.push(step);
  }
  const parent = randomUUID(),
    batch = randomUUID();
  const heading = 'Parallel chats · ' + steps[0].goal.replace(/\s+/g, ' ').slice(0, 60);
  if (pin)
    await preparePull(folder, project, pin).catch(() =>
      error(409, 'Select the pull request again. Its reviewed commit is unavailable.')
    );
  const { seedPreset, startPreset } = await import('./tools.ts');
  const run = randomUUID();
  await mem.db.transaction(async (tx) => {
    await tx.query('insert into chats(id,title,folder_id) values($1,$2,$3)', [
      parent,
      heading,
      folder
    ]);
    const lead = steps[0].workers[0].target;
    await tx.query('insert into settings(key,value) values($1,$2)', [
      chatChoiceKey(parent),
      JSON.stringify({
        profile: lead.profileId,
        override: { model: lead.model ?? '', effort: lead.effort ?? '' }
      })
    ]);
    await seedPreset(tx, {
      id: run,
      batch,
      parent,
      folder,
      title: heading,
      steps,
      envelope,
      permissions: envelopePermissions(parent, folders, envelope),
      playbook: playbook(heading, steps, true),
      sourceRef: { ...sourceFor(heading, run), sha: pin?.sha }
    });
  });
  void startPreset(run);
  return { parent, batch };
}
