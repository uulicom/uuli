import { orphanedReceipt } from './store-types.ts';
import { workerSpec } from './spec.ts';
import type { SpecialistTarget, AgentCli, RunStatus, TaskStatus } from '@uuli/contract';
import type { Db } from '@uuli/memory';
import { AI_NAME } from '../../chats/progress.ts';
import type { SidebarRun } from '../../chats/sidebar-runs.ts';
import type { WaitReason } from '../../chats/workflow-activity.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { starterFaces } from './builtins.ts';
import { waitingWave } from './builds.ts';

const starters = new Map(starterFaces().map((a) => [a.id, a]));
export function starterName(id?: string | null) {
  if (id === 'inline-integration') return 'Uuli';
  return id ? starters.get(id)?.name : undefined;
}

// A follow-up rewrites the task timestamps. The map needs the original assignment.
export const firstTurn = `left join lateral (
  select min(created_at) filter (where kind='worker_started') as started,
    min(created_at) filter (where kind in ('worker_completed','worker_failed','worker_cancelled','worker_stopped','worker_waiting_user','worker_interrupted','worker_paused_quota')) as finished
  from workflow_events where run_id=t.run_id and task_id=t.id
) first_turn on true`;

type Capacity = { active: number; limit: number; perFolder: ReadonlyMap<string, number> };
export type WaitFields = {
  folder: string | null;
  folderLimit?: number;
  waitingWave?: number;
  runstate: string;
  status: string;
  cli: string;
  reset?: number;
};

export function waitReason(row: WaitFields, capacity: Capacity): WaitReason | undefined {
  const { folder, folderLimit, waitingWave, cli, reset } = row;
  if (row.runstate === 'paused_quota')
    return {
      kind: 'quota',
      provider: AI_NAME[cli as AgentCli] ?? cli,
      resetsAt: reset ?? undefined
    };
  if (row.status !== 'queued') return;
  if (waitingWave) return { kind: 'wave', waitingWave };
  const { active, limit, perFolder } = capacity;
  if (active >= limit) return { kind: 'concurrency_global', active, limit };
  const local = folder ? (perFolder.get(folder) ?? 0) : 0;
  if (folder && folderLimit && local >= folderLimit)
    return { kind: 'concurrency_folder', folderId: folder, active: local, limit: folderLimit };
  return { kind: 'starting' };
}

type Task = {
  target?: SpecialistTarget;
  taskId: string;
  started: number | null;
  firstStarted: number | null;
  firstFinished: number | null;
  finished: number | null;
  lastHandoff: string | null;
  stage: string;
  child?: string;
  agent?: string;
  name?: string;
  icon?: string;
  status: TaskStatus;
  cli: string;
  reset?: number;
  attempt: number;
};
type Row = {
  id: string;
  parent: string;
  leadId?: string;
  leadName?: string;
  leadIcon?: string;
  title: string;
  runstate: RunStatus;
  idx: number;
  folder: string | null;
  folderLimit?: number;
  waitingWave?: number;
  started: Date;
  updated: Date;
  orchestrated: boolean;
  stages: {
    id: string;
    role?: string;
    dependsOn?: string[];
    name: string;
    target?: SpecialistTarget;
    agent?: string;
    specialist?: string;
    icon?: string;
  }[];
  tasks: Task[];
};

// Both desktop and phone list the whole team. A missing child with a receipt
// could leak a deleted worker's contribution even when the parent is visible.
export const linkedTeam = `p.archived_at is null and p.folder_id is not distinct from r.folder_id
  and not exists (select 1 from workflow_tasks t left join chats c on c.id=t.child_chat_id
    where t.run_id=r.id and (${orphanedReceipt}
      or (t.child_chat_id is not null and (c.archived_at is not null
        or c.context is distinct from 'handoff:'||p.id or c.folder_id is distinct from r.folder_id))))`;

// Only read sidebar metadata. Never send instructions, provider profiles or receipts.
export async function sidebarRuns(db: Db, capacity: Capacity, child: string | null) {
  const { rows } = await db.query<Row>(
    `with recent as (
      select id from workflow_runs where status in ('completed','failed','cancelled')
      order by updated_at desc limit 200
    )
    select case when p.context like 'agent:%' then substring(p.context from 7) end as "leadId",
      lead.name as "leadName",lead.icon as "leadIcon",
      r.id, r.title, r.stages->0 ? 'envelope' as orchestrated, r.status as runstate, r.parent_chat_id as parent, r.folder_id as folder,
      r.current_stage_index as idx, r.created_at as started, r.updated_at as updated,
      (s.value->>'maxConcurrentWorkers')::int as "folderLimit", ${waitingWave} as "waitingWave",
      (select jsonb_agg(jsonb_build_object('id',stage->>'id','dependsOn',stage->'dependsOn','role',stage->>'role','name',stage->>'name',
        'target',(stage->'workers'->0->'target')-'profileId','agent',stage->'workers'->0->>'id','specialist',coalesce(a.name,stage->'workers'->0->'standIn'->>'name'),'icon',coalesce(a.icon,stage->'workers'->0->'standIn'->>'icon')) order by n)
        from jsonb_array_elements(r.stages) with ordinality stages(stage,n)
        left join agents a on a.id=stage->'workers'->0->>'id' and (a.scope='global' or a.folder_id=r.folder_id)) as stages,
      (select jsonb_agg(jsonb_build_object('stage',t.stage_id,'child',c.id,
          'taskId',t.id,'started',floor(extract(epoch from t.started_at)*1000),
          'finished',floor(extract(epoch from t.finished_at)*1000),
          'firstStarted',floor(extract(epoch from first_turn.started)*1000),
          'firstFinished',floor(extract(epoch from first_turn.finished)*1000),
          'lastHandoff',case when c.id=$1 then (
            select m.id from chat_messages m where m.chat_id=c.id and m.trail ? 'handoff'
            order by m.created_at desc limit 1) end,
          'target',t.target-'profileId','agent',t.agent_id,'name',a.name,'icon',a.icon,'status',t.status,'attempt',t.stage_attempt,
          'cli',t.target->>'cli','reset',(t.escalation->>'reset')::float8)
          order by t.created_at desc,t.stage_attempt desc,
            array_position(array(select stage->>'id' from jsonb_array_elements(r.stages) stage),t.stage_id) desc,t.id)
        from workflow_tasks t ${firstTurn}
        left join agents a on a.id=t.agent_id and (a.scope='global' or a.folder_id=r.folder_id)
        left join chats c on c.id=t.child_chat_id and c.context='handoff:'||p.id
          and c.archived_at is null and c.folder_id is not distinct from r.folder_id
        where t.run_id=r.id and (t.child_chat_id is null or c.id is not null)) as tasks
    from workflow_runs r
    join chats p on p.id=r.parent_chat_id and ${linkedTeam}
    left join agents lead on p.context='agent:'||lead.id and (lead.scope='global' or lead.folder_id=r.folder_id)
    left join settings s on s.key='folder-defaults:'||r.folder_id
    where r.status not in ('completed','failed','cancelled') or r.id in (select id from recent)
      or r.id in (select run_id from workflow_tasks where child_chat_id=$1)
    order by r.created_at,r.id`,
    [child]
  );
  const ids = new Set<string>();
  for (const r of rows) {
    ids.add(r.parent);
    for (const task of r.tasks ?? []) if (task.child) ids.add(task.child);
  }
  if (!ids.size) return [];
  const { runHasPreview } = await import('../live/dev-server.ts');
  const { parentState } = await import('../chats.ts');
  const chats = await db.query<TitledChat>(
    'select id,title,title_private,created_at from chats where id=any($1::text[])',
    [[...ids]]
  );
  const hidden = await markedPrivate(chats.rows, db);
  const runs: SidebarRun[] = [];
  for (const r of rows) {
    if (!r.tasks || hidden.has(r.parent) || r.tasks.some((t) => t.child && hidden.has(t.child)))
      continue;
    const stages = r.stages.map((stage) => {
      const tasks = r.tasks.filter((t) => t.stage === stage.id);
      const latest = tasks.filter((t) => t.attempt === tasks[0]?.attempt);
      const task =
        latest.find((t) => t.status === r.runstate) ??
        latest.find((t) => t.status !== 'completed') ??
        latest[0];
      const children = [...new Set([task, ...tasks].flatMap((t) => (t?.child ? [t.child] : [])))];
      const spec = task
        ? workerSpec(task.agent, task.target)
        : workerSpec(stage.agent, stage.target);
      const agent =
        (spec && AI_NAME[spec.provider]) ??
        task?.name ??
        starterName(task?.agent) ??
        stage.specialist ??
        starterName(stage.agent) ??
        stage.name;
      const icon = spec
        ? undefined
        : (task?.icon ?? stage.icon ?? starters.get(task?.agent ?? stage.agent ?? '')?.icon);
      const attempts = tasks
        .map((t) => ({
          taskId: t.taskId,
          attempt: t.attempt,
          child: t.child ?? undefined,
          status: t.status,
          spec: workerSpec(t.agent, t.target),
          agent: t.name ?? starterName(t.agent) ?? agent,
          started: t.started ?? undefined,
          firstStarted: t.firstStarted ?? undefined,
          firstFinished: t.firstFinished ?? undefined,
          finished: t.finished ?? undefined,
          lastHandoff: t.lastHandoff ?? undefined
        }))
        .sort((a, b) => a.attempt - b.attempt);
      return {
        task,
        layer: {
          ...(stage.dependsOn && {
            after: stage.dependsOn.map((id) => r.stages.findIndex((s) => s.id === id) + 1)
          }),
          name: stage.name,
          role: stage.role,
          agent,
          spec,
          icon,
          children,
          attempts
        }
      };
    });
    const task = stages[r.idx]?.task;
    if (!task) continue;
    const live = r.runstate === 'running' || r.runstate === 'aligning';
    runs.push({
      id: r.id,
      parent: r.parent,
      ...(r.runstate === 'running' &&
        r.orchestrated && {
          parentState: parentState(r.parent, r.id),
          parentAgent:
            r.leadId && (r.leadName || starterName(r.leadId))
              ? {
                  id: r.leadId,
                  name: r.leadName ?? starterName(r.leadId)!,
                  icon: r.leadIcon ?? r.leadId.replace(/^builtin-/, 'portrait:')
                }
              : undefined
        }),
      title: r.title,
      folder: r.folder,
      idx: r.idx,
      ...(runHasPreview(r.id) && { previewRunning: true }),
      runstate: r.runstate,
      orchestrated: r.orchestrated || undefined,
      status: task.status,
      started: r.started.getTime(),
      finished: live ? undefined : r.updated.getTime(),
      waitReason: waitReason({ ...r, ...task }, capacity),
      child: task.child ?? r.tasks.find((t) => t.child)?.child,
      stages: stages.map((s) => s.layer)
    });
  }
  return runs;
}
