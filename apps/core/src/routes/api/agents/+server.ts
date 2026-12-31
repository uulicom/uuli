import { basename } from 'node:path';
import { baseLabel, profileName } from '#lib/permits/run-access.ts';
import { workerPermissionsCurrent } from '#lib/server/live/worker-grants.ts';
import { liveUsage } from '#lib/server/ai/live-usage.ts';
import { usageColumns } from '#lib/server/workflows/telemetry.ts';
import { guidanceFor } from '#lib/server/workflows/receipt.ts';
import {
  savedComments,
  savedHistory,
  withComments
} from '#lib/server/workflows/parent-activity.ts';
import { postedSummaries } from '#lib/server/workflows/posted.ts';
import { planState, changePolicy, visibleRun } from '#lib/server/workflows/autonomy.ts';
import { runHasPreview } from '#lib/server/live/dev-server.ts';
import { setRunMode, canElevate } from '#lib/server/workflows/modes.ts';
import { AI_NAME } from '#lib/chats/progress.ts';
import { personalityLimit } from '#lib/chats/agent-personality.ts';
import { teamRequest } from '#lib/server/workflows/observe.ts';
import {
  library,
  launchBatch,
  launchHandoff,
  launchRevision,
  definition,
  compile,
  starters
} from '#lib/server/workflows/library.ts';
import { workers } from '#lib/server/workflows/active.ts';
import { workerSpec } from '#lib/server/workflows/spec.ts';
import type { SpecialistTarget } from '@uuli/contract';
import { permitAsks } from '#lib/server/ai/permits.ts';
import { type Step } from '#lib/server/workflows/store-types.ts';
import { parseBuilds, waitingWave } from '#lib/server/workflows/builds.ts';
import { agentInstructions } from '#lib/chats/agent-personality.ts';
import { createHash } from 'node:crypto';
import {
  waitReason,
  sidebarRuns,
  firstTurn,
  starterName,
  type WaitFields
} from '#lib/server/workflows/sidebar.ts';
import {
  drain,
  signInFailure,
  legacySignInColumn,
  workerCapacity,
  workerLimit,
  canRenewRunning,
  resume,
  cancelRun,
  stopRun,
  requestChanges
} from '#lib/server/workflows/runner.ts';
import { addable } from '#lib/server/live/write-scope.ts';
import type { AccessChoice } from '@uuli/contract';
import {
  developerIdentityMatches,
  folderKey,
  folderDefaults,
  resolvedFolder
} from '#lib/server/folder-defaults.ts';
import { branchChoices } from '#lib/server/live/worktree.ts';
import { randomUUID } from 'node:crypto';
import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { catalog, validChoice } from '#lib/server/chat-models.ts';
import { changeRoster, collectRetired, impact } from '#lib/server/workflows/retirement.ts';
import { roster, teamRoster } from '#lib/server/workflows/store.ts';
import { agentIcon, avatarIcon, normalizeAvatar } from '#lib/server/workflows/identity.ts';
import { markedPrivate, type TitledChat } from '#lib/server/chat-privacy.ts';
import { sessionOf } from '#lib/server/live/session.ts';
import { hasToken } from '#lib/server/gate/stand-ins.ts';
import type { TaskStatus, StageDefinition } from '@uuli/contract';

const headers = { 'cache-control': 'no-store' };

async function available() {
  const { profiles, primary } = await catalog();
  return profiles
    .filter((p) => !p.signInId)
    .sort((a, b) => Number(b.id === primary) - Number(a.id === primary));
}

// Rebuild choices from this run's own folder at approval time. Never trust a
// submitted provider target, mode, or agent instructions from a proposal.
function publicScope(scope: Step['envelope'], allowAuto: boolean) {
  if (!scope) return;
  const { posture, allowLocalPreviews, maxConcurrency, softBudget, project } = scope;
  return {
    posture,
    allowLocalPreviews,
    allowPackageInstalls: scope.allowPackageInstalls,
    maxConcurrency,
    softBudget,
    project: !!project,
    canElevate: allowAuto
  };
}
export async function GET({ url }) {
  const db = (await memory()).db;
  if (url.searchParams.has('worker-limit')) return json(await workerLimit(), { headers });
  const capacity = async () => ({
    limit: await workerLimit(),
    ...workerCapacity()
  });
  const folder = url.searchParams.get('folder') || undefined;
  const agentId = url.searchParams.get('impact');
  if (agentId)
    return json(
      await impact(
        db,
        agentId,
        folder,
        (await available()).map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
      ),
      { headers }
    );
  if (url.searchParams.has('library')) {
    const profiles = await available();
    const { agents, removed } = await teamRoster(
      db,
      folder,
      profiles.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
    );
    if (removed.some((a) => !a.builtin)) await collectRetired(db);
    const workflows = await library(db, folder);
    const resolved = folder ? await resolvedFolder(db, folder) : undefined;
    const project = resolved?.defaults.project;
    const grant = resolved?.defaults.developer;
    const access =
      project && grant ? await (await memory()).getSetting<AccessChoice>('access') : undefined;
    const root =
      project &&
      access?.liveReads &&
      access.liveWrites &&
      !access.privateMode &&
      addable(project, access);
    const canElevate = !!(
      root &&
      root.ok &&
      root.kind === 'code' &&
      resolved?.defaults.isolated === true &&
      grant?.scope === 'folder' &&
      grant.identity &&
      developerIdentityMatches(grant.identity, resolved.id, root.path)
    );
    const defaults = folder ? await folderDefaults(folder) : {};
    const branches =
      project && url.searchParams.has('branches') ? await branchChoices(project) : [];
    return json(
      {
        agents,
        removed,
        profiles,
        // Folder workflows are links only. Load their agents and revision in the owning folder.
        folderWorkflows:
          !folder && url.searchParams.has('directory')
            ? (
                await db.query(`select w.id,w.name,w.folder_id as "folderId",jsonb_array_length(w.stages) as steps
              from workflows w join chat_folders f on f.id=w.folder_id
              where w.scope='folder' order by w.updated_at desc, w.name`)
              ).rows
            : undefined,
        teamRevision: launchRevision([], agents, defaults.agentNotes),
        workflows: workflows.map((w) => ({
          ...w,
          revision: launchRevision(w.stages, agents, defaults.agentNotes)
        })),
        project,
        canElevate,
        branches,
        maxWorkers: await workerLimit(),
        notes: defaults.agentNotes,
        defaultWorkflowId: defaults.defaultWorkflowId
      },
      { headers }
    );
  }
  if (url.searchParams.has('working')) {
    const q = await db.query("select 1 from workflow_tasks where status='running' limit 1");
    return json(!!q.rows.length, { headers });
  }
  if (url.searchParams.has('sidebar') || url.searchParams.has('waiting')) {
    const rows = await db.query<{ id: string }>(
      "select distinct parent_chat_id as id from workflow_runs where status in ('waiting_alignment','waiting_gate','needs_user','paused_quota','interrupted')"
    );
    const waiting = rows.rows.map((r) => r.id);
    if (!url.searchParams.has('sidebar')) return json(waiting, { headers });
    return json(
      {
        waiting,
        summaries: await postedSummaries(db),
        runs: await sidebarRuns(db, await capacity(), url.searchParams.get('child'))
      },
      { headers }
    );
  }
  const task = url.searchParams.get('details');
  if (task) {
    const row = (
      await db.query<{
        child_chat_id: string;
        run_id: string;
        parent_chat_id: string;
        receipt: unknown;
        profile: string;
        version: number;
      }>(
        `select t.child_chat_id,t.run_id,r.parent_chat_id,t.receipt,r.version,t.target->>'profileId' as profile from workflow_tasks t join workflow_runs r on t.run_id=r.id where t.id=$1`,
        [task]
      )
    ).rows[0];
    if (!row) error(404);
    const chats = await db.query<TitledChat>(
      'select id,title,created_at,title_private from chats where id=$1 or id in (select child_chat_id from workflow_tasks where run_id=$2)',
      [row.parent_chat_id, row.run_id]
    );
    if ((await markedPrivate(chats.rows)).size) error(403);
    const path = url.searchParams.get('path');
    if (path) {
      const session = sessionOf(row.child_chat_id);
      if (!session?.worktree) error(409);
      const { workflowChanges } = await import('#lib/server/live/worktree.ts');
      const changes = await workflowChanges(session.worktree, path);
      if (!changes?.patch || sessionOf(row.child_chat_id)?.id !== session.id) error(409);
      return json({ patch: changes.patch }, { headers });
    }
    const source = (
      await db.query<{ stages: StageDefinition[]; folder_id: string; status: string }>(
        'select stages,folder_id,status from workflow_runs where id=$1 and version=$2',
        [row.run_id, row.version]
      )
    ).rows[0];
    if (!source) error(409);
    const firstStage = source.stages[0] as Step | undefined;
    let renewal;
    if (
      firstStage?.envelope &&
      firstStage.permissions &&
      firstStage.permissions.parent === row.parent_chat_id &&
      !workerPermissionsCurrent(firstStage.permissions, row.parent_chat_id) &&
      (['interrupted', 'paused_quota', 'needs_user'].includes(source.status) ||
        (source.status === 'running' && (await canRenewRunning(db, row.run_id))))
    ) {
      const { project, approvedProviders } = firstStage.envelope;
      const names = (await available()).map(({ cli, id, label }) => ({
        cli,
        profileId: id,
        label
      }));
      renewal = {
        project: project && basename(project.path),
        base: project && baseLabel(project.baseBranch),
        profiles: approvedProviders.map((p) => profileName(p, names))
      };
    }
    const catalogProfiles = firstStage?.envelope ? await available() : [];
    const profiles = firstStage?.envelope
      ? firstStage.envelope.approvedProviders.map((p) => ({
          id: p.profileId,
          label:
            catalogProfiles.find((c) => c.id === p.profileId && c.cli === p.cli)?.label ?? p.cli
        }))
      : [
          ...new Map(
            source.stages.flatMap((s) =>
              ((s as import('#lib/server/workflows/store-types.ts').Step).workers ?? []).map(
                (w) =>
                  [
                    w.target.profileId,
                    {
                      id: w.target.profileId,
                      label: [w.target.cli, w.target.model].filter(Boolean).join(' · ')
                    }
                  ] as const
              )
            )
          ).values()
        ];
    const allowAuto = await canElevate(
      db,
      source.folder_id,
      (source.stages[0] as Step)?.envelope?.project?.path
    );
    const stages = source.stages.map((s) => {
      const first = (s as import('#lib/server/workflows/store-types.ts').Step).workers?.[0];
      return {
        standIn: first?.standIn && {
          ...first.standIn,
          instructions: first.instructions,
          provider: AI_NAME[first.target.cli]
        },
        envelope: publicScope((s as Step).envelope, allowAuto),
        spec: workerSpec(first?.id, first?.target),
        id: s.id,
        dependsOn: s.dependsOn,
        item: (s as Step).item,
        forEach: s.forEach,
        integrate: s.integrate,
        revisions: s.revisions,
        name: s.name,
        role: s.role,
        goal: s.goal,
        briefTemplate: s.briefTemplate,
        gate: s.gate,
        interaction: s.interaction,
        parallelism: s.parallelism,
        workspace: s.workspace.fromStageId === 'parent' ? { mode: 'new_worktree' } : s.workspace,
        agentId: s.agentId,
        agentIds: s.agentIds,
        loop: s.loop,
        artifactName: s.artifactName,
        targetOverride: s.targetOverride
      };
    });
    const steps = await db.query<{
      task: string;
      child: string | null;
      agent: string | null;
      target: SpecialistTarget;
      specialist: string | null;
      legacySignIn: boolean;
      openCalls: string[] | null;
    }>(
      `select first_turn.started as "firstStarted",first_turn.finished as "firstFinished", t.stage_id as stage,t.target,t.agent_id as agent,t.stage_attempt as attempt,t.status,
        case when t.status='failed' then t.receipt->'error'->>'code' end as "errorCode",
        ${legacySignInColumn} as "legacySignIn",
        (t.workspace ? 'checkout' and t.target->>'mode' <> 'plan' and t.agent_id <> 'inline-integration') as "canRework",
        t.workspace ? 'returnedTo' as "returned",t.id as task,t.child_chat_id as child,coalesce(t.started_at,t.created_at) as started,t.finished_at as finished,
        case when t.agent_id='inline-integration' then 'Uuli' else (select a.name from agents a where a.id=t.agent_id) end as specialist,
        case when t.status not in ('queued','running') then left(t.receipt->>'summary',2000) end as summary,case when t.status not in ('queued','running') then jsonb_array_length(t.receipt->'changedFiles') end as files,
        case when t.status not in ('queued','running') then t.receipt->'findings' end as findings,case when t.status not in ('queued','running') then t.receipt->'checks' end as checks,
        count(e.tokens) > 0 as "hasUsage",
        array_agg(e.id) filter (where e.id is not null and e.ok is null) as "openCalls",
        ${usageColumns}
       from workflow_tasks t ${firstTurn} left join egress e on e.task_id=t.id and e.run_id=t.run_id
       where t.run_id=$1 group by t.id,first_turn.started,first_turn.finished order by t.created_at,t.stage_attempt,t.id`,
      [row.run_id]
    );
    // Resolve the open rows before further reads. Never send ledger IDs to the browser.
    const measuredSteps = steps.rows.map(({ openCalls, ...step }) => ({
      ...step,
      liveUsage: liveUsage(openCalls)
    }));
    const orchestrator = await db.query(
      `select 'Orchestrator' as stage,'Parent' as agent,1 as attempt,count(e.tokens) > 0 as "hasUsage",
        ${usageColumns} from egress e
      where run_id=$1 and task_id is null having count(*)>0`,
      [row.run_id]
    );
    const { coordinating, parentActivity, parentState, teamDeliveries, liveTeamHistory } =
      await import('#lib/server/chats.ts');
    const showPosts = await visibleRun(db, {
      id: row.run_id,
      parent_chat_id: row.parent_chat_id,
      folder_id: source.folder_id
    });
    const existingPosts = showPosts
      ? (
          await db.query<import('#lib/chats/workflow-activity.ts').TeamPost>(
            `select id,created_at as at,role,text,failed, trail ? 'profileReply' as "profileReply",trail->>'teamDelivery' as delivery from chat_messages
       where chat_id=$1 and trail->>'teamRun'=$2 and not (trail ? 'internalPrompt') and role in ('you','uuli')
       union all select id,created_at as at,'uuli',payload->>'text',false,false,null
       from workflow_events where run_id=$2 and kind='coordinator_update'
       order by at,id`,
            [row.parent_chat_id, row.run_id]
          )
        ).rows
      : [];
    const events = await db.query(
      `select id,created_at as at,kind,payload from workflow_events where run_id=$1 and
      (kind in ('review','orchestrator_answer','path_template','team_message','team_update') or
       (kind='proposal' and task_id=$2 and created_at >=
          (select coalesce(started_at,created_at) from workflow_tasks where id=$2)))
       order by created_at,id`,
      [row.run_id, task]
    );
    const { visiblePulls } = await import('#lib/server/live/pull-watch.ts');
    const pull = (await visiblePulls())[row.child_chat_id];
    const child = row.child_chat_id;
    const links = child
      ? await (await memory()).getSetting<Record<string, unknown>>('linked-pulls:' + child)
      : undefined;
    const { previewRows } = await import('#lib/server/live/dev-server.ts');
    const { localPreviewUrl } = await import('#lib/chats/development.ts');
    const session = child ? sessionOf(child) : undefined;
    const previews = session?.worktree
      ? previewRows().flatMap((p) => {
          if (!p.ready || p.chat !== child || p.session !== session.id) return [];
          const url = localPreviewUrl(p.port, p.launchUrl);
          return url ? [{ name: p.service || 'Preview', url }] : [];
        })
      : [];
    const plan = await planState(db, row.run_id);
    const access = showPosts && (await (await memory()).getSetting<AccessChoice>('access'));
    const shareActivity =
      access && access.liveReads && !access.privateMode && access.aiReadsText !== false;
    const comments = shareActivity ? await savedComments(db, row.parent_chat_id, row.run_id) : [];
    const active = !['completed', 'failed', 'cancelled'].includes(source.status);
    const teamHistory = shareActivity ? await savedHistory(db, row.parent_chat_id, row.run_id) : [];
    if (shareActivity && active) {
      teamHistory.push(...liveTeamHistory(row.parent_chat_id, row.run_id));
      for (const { child, task } of steps.rows)
        if (child) teamHistory.push(...liveTeamHistory(child, row.run_id, task));
    }
    const deliveries = teamDeliveries(row.parent_chat_id, row.run_id);
    const team = withComments(
      existingPosts,
      comments,
      shareActivity && active ? parentActivity(row.parent_chat_id, row.run_id) : undefined
    );
    return json(
      {
        pull,
        previews,
        linked: Object.keys(links ?? {}).length > 0,
        availableChild: session?.worktree && !workers.has(child) ? child : undefined,
        slice: (source.stages as Step[]).find((s) => s.slice)?.slice,
        profiles: profiles.filter((p) => p.id && p.id !== row.profile),
        stages,
        renewal,
        parentActivity: team.parentActivity,
        teamHistory: [...new Map(teamHistory.map((item) => [item.id, item])).values()],
        teamPosts: team.teamPosts.map((p) => ({
          ...p,
          delivery: deliveries.get(p.id) ?? p.delivery ?? undefined
        })),
        parentState: showPosts ? parentState(row.parent_chat_id, row.run_id) : undefined,
        coordinating: showPosts && coordinating(row.parent_chat_id, row.run_id),
        ...plan,
        template: events.rows.find((e) => e.kind === 'path_template')?.payload,
        folder: source.folder_id,
        steps: [
          ...measuredSteps.map(({ target, legacySignIn, ...step }) => ({
            ...step,
            // Read old attempts without modifying the receipt or exposing the chat.
            ...(legacySignIn && {
              errorCode: 'provider_unavailable',
              summary: signInFailure(target.cli).userMessage
            }),
            spec: workerSpec(step.agent, target),
            specialist:
              step.specialist ??
              starterName(step.agent) ??
              stages.find((s) => s.standIn?.id === step.agent)?.standIn?.name
          })),
          ...orchestrator.rows
        ],
        receipt: row.receipt,
        events: events.rows,
        version: row.version
      },
      { headers }
    );
  }
  const parent = url.searchParams.get('parent');
  const workerRun = parent ? url.searchParams.get('workerRun') : null;
  const guidance = !!parent && (url.searchParams.has('guidance') || !!workerRun);
  const slots = await capacity();
  const { parentState } = await import('#lib/server/chats.ts');
  const rows = await db.query<
    WaitFields & {
      coordinatorId?: string;
      coordinatorName?: string;
      coordinatorIcon?: string;
      target: SpecialistTarget;
      nextId?: string;
      nextName?: string;
      source?: string;
      initiative?: string;
      initiativeTitle?: string;
      version: number;
      stage: string;
      built: boolean;
      paths: boolean;
      teamMessages?: number;
      pathStates?: string[];
      chain: string[];
      idx: number;
      summary: string | null;
      paused?: import('@uuli/contract').HandoffReceipt;
      siblings?: string[];
      task: string;
      runstate: string;
      managed: boolean;
      goal: string;
      alert: boolean;
      id: string;
      parent: string;
      child: string;
      agent: string | null;
      icon?: string;
      specialist?: string;
      model?: string;
      effort?: string;
      cli: string;
      folderName?: string;
      title: string;
      status: TaskStatus;
      started: Date;
      finished: Date | null;
      tokens: string;
    }
  >(
    `select case when p.context like 'agent:%' then substring(p.context from 7) end as "coordinatorId",
     lead.name as "coordinatorName",lead.icon as "coordinatorIcon",
     r.id,r.parent_chat_id as parent,coalesce(t.child_chat_id,r.parent_chat_id) as child,t.agent_id as agent,
      (select name from chat_folders where id=r.folder_id) as "folderName",r.folder_id as folder,(select (s.value->>'maxConcurrentWorkers')::int from settings s where s.key='folder-defaults:'||r.folder_id) as "folderLimit",
      r.stages->0 ? 'dependsOn' as paths,
      (select count(*)::int from workflow_events where run_id=r.id and kind in ('team_message','team_update','coordinator_update','plan_change'))
        + (select count(*)::int from chat_messages m where m.chat_id=r.parent_chat_id and m.trail->>'teamRun'=r.id and not (m.trail ? 'internalPrompt')) as "teamMessages",
      case when r.stages->0 ? 'dependsOn' then array(select
        (select w.status from workflow_tasks w where w.run_id=r.id and w.stage_id=step->>'id' limit 1)
        from jsonb_array_elements(r.stages) step) end as "pathStates",
      case when not (r.stages->0 ? 'dependsOn') and r.stages->r.current_stage_index->>'interaction'<>'collaborate' then
        r.stages->(r.current_stage_index+1)->'workers'->0->>'id' end as "nextId",
      coalesce((select name from agents where id=r.stages->(r.current_stage_index+1)->'workers'->0->>'id'),
        r.stages->(r.current_stage_index+1)->'workers'->0->'standIn'->>'name') as "nextName",
      r.batch_id as "batchId", t.target,t.target->>'mode' as mode,
      exists(select 1 from jsonb_array_elements(r.stages) with ordinality s(step,n)
        where n>r.current_stage_index and step->>'role'='build') as "hasBuilder",
      r.initiative_id as initiative,r.initiative_title as "initiativeTitle",
      exists(select 1 from workflow_runs later where later.initiative_id=r.initiative_id
       and later.build_wave>r.build_wave) as "hasDependents",
      r.build_wave as wave,${waitingWave} as "waitingWave",
      r.stages->r.current_stage_index->>'role' as role,
      t.id as task,r.version,case when r.source_ref->>'kind'<>'manual' then r.source_ref->>'label' end as source,r.status as runstate,r.current_stage_index as idx,
      r.stages->r.current_stage_index->>'name' as stage,
      exists(select 1 from workflow_tasks b where b.run_id=r.id and b.status='completed'
        and b.stage_id in (select s->>'id' from jsonb_array_elements(r.stages) s where s->>'role'='build')) as built,
      array(select s->>'name' from jsonb_array_elements(r.stages) s) as chain,
      (r.stages->r.current_stage_index->'workers') is not null as managed,
      case when $4 and r.status='needs_user' and t.status='waiting_user' then t.receipt end as paused,
      case when $4 and r.status='needs_user' then array(select distinct child_chat_id from workflow_tasks
        where run_id=r.id and child_chat_id is not null) end as siblings,
      case when r.id=$3 and r.status in ('needs_user','waiting_gate','waiting_alignment','paused_quota','interrupted')
        then case when t.stage_attempt>1 and r.status='needs_user'
          and r.stages->r.current_stage_index->>'role'='build'
          and t.receipt->'findings' @> '[{"severity":"blocking","resolution":{"status":"deferred"}}]'::jsonb
          then 'A rework blocker was deferred.'
          else left(t.receipt->>'summary',400) end end as summary,t.goal,(t.escalation->>'reset')::float8 as reset,
      r.soft_token_alert is not null and
        (select coalesce(sum(e.tokens),0) from egress e where e.run_id=r.id)>=r.soft_token_alert as alert,
      t.target->>'cli' as cli,t.target->>'model' as model,t.target->>'effort' as effort,
      coalesce((select a.icon from agents a where a.id=t.agent_id),r.stages->r.current_stage_index->'workers'->0->'standIn'->>'icon') as icon,
      coalesce((select a.name from agents a where a.id=t.agent_id),r.stages->r.current_stage_index->'workers'->0->'standIn'->>'name') as specialist,t.title,t.status,r.created_at as started,r.updated_at as updated,case when r.status in ('completed','failed','cancelled','waiting_gate') then r.updated_at end as finished,
      (select coalesce(sum(e.tokens),0)::text from egress e where e.run_id=r.id) as tokens
     from workflow_runs r join workflow_tasks t on t.run_id=r.id
     join chats c on c.id=coalesce(t.child_chat_id,r.parent_chat_id) join chats p on p.id=r.parent_chat_id
     left join agents lead on p.context='agent:'||lead.id and (lead.scope='global' or lead.folder_id=r.folder_id)
     where p.archived_at is null and c.archived_at is null
       and p.folder_id is not distinct from r.folder_id and c.folder_id is not distinct from r.folder_id
       and (t.child_chat_id is null or c.context='handoff:'||p.id)
       and t.stage_id=r.stages->r.current_stage_index->>'id'
       and t.stage_attempt=(select max(w.stage_attempt) from workflow_tasks w
         where w.run_id=r.id and w.stage_id=t.stage_id)
       and ($1::text is null or (r.folder_id=$1 and p.folder_id=$1 and c.folder_id=$1))
       and ($2::text is null or r.parent_chat_id=$2)
       and ($3::text is null or r.id=$3)
     order by (r.status in ('completed','failed','cancelled')),r.updated_at desc,t.id limit 200`,
    [folder ?? null, parent, workerRun, guidance]
  );
  const ids = [...new Set(rows.rows.flatMap((r) => [r.parent, r.child, ...(r.siblings ?? [])]))];
  const chats = await db.query<TitledChat>(
    `select id,title,title_private,created_at from chats where id=any($1::text[])
      or id in (select child_chat_id from workflow_tasks where run_id=$2)`,
    [ids, workerRun]
  );
  const hidden = await markedPrivate(chats.rows);
  const questions = new Set(
    permitAsks()
      .filter((a) => a.questions)
      .map((a) => a.chat)
  );
  const visible = new Set(chats.rows.filter((c) => !hidden.has(c.id)).map((c) => c.id));
  return json(
    rows.rows.map(
      ({ paused, siblings, target, coordinatorId, coordinatorName, coordinatorIcon, ...r }) => {
        const worker = workers.get(r.child);
        if (worker?.task.id === r.task && r.status === 'running') {
          if (questions.has(r.child)) r.status = 'waiting_user';
          else if (worker.answerQuestion) r.status = 'waiting_orchestrator';
        }
        const show =
          visible.has(r.parent) &&
          visible.has(r.child) &&
          (!workerRun || !hidden.size) &&
          (!siblings || siblings.every((id) => visible.has(id)));
        const nextAgent =
          show && r.nextId
            ? (r.nextName ?? starterName(r.nextId) ?? r.chain[r.idx + 1])
            : undefined;
        return {
          ...r,
          previewRunning: show && runHasPreview(r.id),
          parentState: show && r.runstate === 'running' ? parentState(r.parent, r.id) : undefined,
          parentAgent:
            show && coordinatorId && (coordinatorName || starterName(coordinatorId))
              ? {
                  id: coordinatorId,
                  name: coordinatorName ?? starterName(coordinatorId),
                  icon: coordinatorIcon ?? coordinatorId.replace(/^builtin-/, 'portrait:')
                }
              : undefined,
          built: !r.paths && r.built,
          teamMessages: show ? r.teamMessages : undefined,
          pathStates: show ? r.pathStates : undefined,
          folder: undefined,
          folderName: show && !folder && !parent ? r.folderName : undefined,
          folderLimit: undefined,
          nextId: undefined,
          nextName: undefined,
          nextAgent,
          guidance:
            show && guidance && r.runstate === 'needs_user' && r.status === 'waiting_user'
              ? guidanceFor(paused ?? null, nextAgent)
              : undefined,
          waitReason: show ? waitReason(r, slots) : undefined,
          canRestart: show && !!worker?.turnSession && !sessionOf(r.child)?.preset?.native,
          source: show ? r.source : undefined,
          initiative: show ? r.initiative : undefined,
          initiativeTitle: show ? r.initiativeTitle : undefined,
          ...(!show && {
            mode: undefined,
            batchId: undefined,
            hasBuilder: undefined,
            role: undefined,
            wave: undefined,
            waitingWave: undefined,
            hasDependents: undefined
          }),
          agent: show ? r.agent : null,
          spec: show ? workerSpec(r.agent, target) : undefined,
          icon: show ? r.icon : undefined,
          specialist: show ? (r.specialist ?? starterName(r.agent)) : undefined,
          model: show ? r.model : undefined,
          effort: show ? r.effort : undefined,
          stage: show ? r.stage : 'Private',
          chain: show ? r.chain : ['Private'],
          idx: show ? r.idx : 0,
          title: show ? r.title : 'Private chat',
          summary: show ? r.summary : null,
          goal: show ? r.goal : '',
          private: !show,
          branch: show ? sessionOf(r.child)?.worktree?.branch : undefined
        };
      }
    ),
    { headers }
  );
}

export async function POST({ request }) {
  const db = (await memory()).db;
  const body = await request.json();
  if (body?.action === 'autonomy') return json(await changePolicy(body));
  if (body?.action === 'set_mode') return json(await teamRequest('mode', () => setRunMode(body)));
  if (['delete', 'undo-delete', 'restore-starters'].includes(body?.action)) {
    const profiles = body.action === 'delete' ? await available() : [];
    return json(
      await changeRoster(
        db,
        body,
        profiles.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
      )
    );
  }
  if (body?.action === 'tickets') {
    const { picker, listTickets } = await import('#lib/server/workflows/sources.ts');
    const parsed = picker.safeParse(body);
    if (!parsed.success) error(400);
    try {
      return json({ tickets: await listTickets(parsed.data) }, { headers });
    } catch {
      error(409);
    }
  }
  if (body?.action === 'worker-limit') {
    return teamRequest('worker-limit', async () => {
      if (!Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > 16) error(400);
      if (body.folderId === undefined)
        await (await memory()).setSetting('maxConcurrentWorkers', body.limit);
      else {
        if (typeof body.folderId !== 'string' || !body.folderId) error(400);
        // Patch only the limit. Preserve grants and any concurrent edits to other preferences.
        const saved = await db.query(
          `insert into settings(key,value)
           select $1,jsonb_build_object('maxConcurrentWorkers',$2::int) from chat_folders where id=$3
           on conflict(key) do update set value=settings.value || excluded.value returning key`,
          [folderKey(body.folderId), body.limit, body.folderId]
        );
        if (!saved.rows.length) error(404);
      }
      void drain();
      return json({ ok: true });
    });
  }
  if (body?.action === 'send_back') {
    const { id, version, reviewerId, builderIds } = body;
    if (
      typeof id !== 'string' ||
      !Number.isSafeInteger(version) ||
      typeof reviewerId !== 'string' ||
      !Array.isArray(builderIds) ||
      !builderIds.length ||
      builderIds.length > 100 ||
      builderIds.some((key) => typeof key !== 'string')
    )
      error(400);
    const { sendBack } = await import('#lib/server/workflows/review-return.ts');
    if (!(await sendBack(id, version, reviewerId, builderIds))) error(409);
    void drain();
    return json({ ok: true });
  }
  if (body?.action === 'stop_run') {
    if (typeof body.id !== 'string' || !body.id) error(400);
    if (!(await stopRun(body.id))) error(404);
    void drain();
    return json({ ok: true });
  }
  if (body?.action === 'decide') {
    const { id, version, decision, content } = body;
    if (
      typeof id !== 'string' ||
      !Number.isSafeInteger(version) ||
      typeof content !== 'string' ||
      content.length > 40000 ||
      hasToken(content) ||
      !['align', 'advance', 'refine', 'resume', 'cancel', 'changes'].includes(decision)
    )
      error(400);
    const ok =
      decision === 'cancel'
        ? await cancelRun(id, version)
        : decision === 'changes'
          ? await teamRequest(
              'rework',
              async () => (await requestChanges(id, version, content)) || error(409)
            )
          : decision === 'resume'
            ? await resume(
                id,
                version,
                content,
                body.switchTo,
                undefined,
                body.renewAccess === true
              )
            : false;
    if (!ok) error(409);
    void drain();
    return json({ ok });
  }
  if (
    body?.action === 'parallel' ||
    body?.action === 'handoff' ||
    body?.action === 'launch' ||
    body?.action === 'save'
  ) {
    if (body.folder != null && typeof body.folder !== 'string') error(400);
    const profiles = await available();
    const agents = await roster(
      db,
      body.folder,
      profiles.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
    );
    if (body.action === 'handoff') {
      const batch = await teamRequest('handoff', () => launchHandoff(body, agents, profiles));
      void drain();
      return json({ batch });
    }
    if (body.action === 'parallel') {
      const { launchParallel } = await import('#lib/server/workflows/parallel.ts');
      const result = await launchParallel(body, agents, profiles);
      void drain();
      return json(result);
    }
    if (body.action === 'launch') {
      if (typeof body.revision !== 'string') error(409);
      const batch = await launchBatch(body, agents, undefined, profiles);
      void drain();
      return json({ batch });
    }
    const parsed = definition.safeParse(body);
    if (!parsed.success || hasToken(JSON.stringify(parsed.data))) error(400);
    const { name, slug, stages, softTokenAlert } = parsed.data;
    const existing = body.workflowId
      ? (await library(db, body.folder)).find((f) => f.id === body.workflowId)
      : undefined;
    if (
      body.workflowId &&
      (!existing || ('folderId' in existing ? existing.folderId : null) !== (body.folder || null))
    )
      error(409);
    if (starters().some((s) => s.slug === slug && s.id !== existing?.id)) error(409);
    if (existing?.id.startsWith('builtin-') && existing.slug !== slug) error(400);
    compile(stages, agents);
    for (const stage of stages)
      if (stage.targetOverride) {
        const t = stage.targetOverride;
        const profile = profiles.find((p) => p.id === t.profileId && p.cli === t.cli);
        if (!profile || !validChoice(profile, { model: t.model ?? '', effort: t.effort ?? '' }))
          error(409);
      }
    const id = existing?.id ?? randomUUID();
    const saved = await db.query(
      `insert into workflows(id,name,slug,scope,folder_id,stages,soft_token_alert,builtin) values($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict(id) do update set name=excluded.name,slug=excluded.slug,stages=excluded.stages,soft_token_alert=excluded.soft_token_alert,updated_at=now()
       where workflows.folder_id is not distinct from excluded.folder_id returning id`,
      [
        id,
        name,
        slug,
        body.folder ? 'folder' : 'global',
        body.folder || null,
        JSON.stringify(stages),
        softTokenAlert ?? null,
        id.startsWith('builtin-')
      ]
    );
    if (!saved.rows.length) error(409);
    return json({ id });
  }
  const { name, slug, instructions, profileId, model, effort, folder } = body ?? {};
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 64 ||
    typeof slug !== 'string' ||
    !/^[a-z][a-z0-9-]{0,47}$/.test(slug) ||
    typeof instructions !== 'string' ||
    !instructions.trim() ||
    instructions.length > 8000 ||
    hasToken(name + instructions) ||
    (folder != null && typeof folder !== 'string')
  )
    error(400);
  if (
    folder != null &&
    !(await db.query('select id from chat_folders where id=$1', [folder])).rows.length
  )
    error(404);
  const profile = (await available()).find((p) => p.id === profileId);
  if (!profile || !validChoice(profile, { model, effort }) || effort === 'persistent') error(400);
  const mode = body.mode ?? 'plan';
  if (!['plan', 'ask', 'auto'].includes(mode)) error(400);
  const target = { profileId, cli: profile.cli, model, effort, mode };
  const agents = await roster(db, folder, [target]);
  const old = agents.find((a) => a.id === body.agentId);
  if (body.agentId != null && (!old || (old.folderId ?? null) !== (folder ?? null))) error(409);
  const policy = (await import('#lib/connections.ts')).policy.safeParse(
    body.connections ?? old?.connections ?? undefined
  );
  if (!policy.success) error(400);
  const personality = body.personality === undefined ? (old?.personality ?? '') : body.personality;
  if (
    typeof personality !== 'string' ||
    personality.length > personalityLimit ||
    hasToken(personality) ||
    personality.includes('\0')
  )
    error(400);
  const summary = body.summary ?? old?.summary ?? '';
  if (typeof summary !== 'string' || summary.length > 100 || hasToken(summary)) error(400);
  const avatar = normalizeAvatar(body.portrait);
  if (body.portrait != null && !avatar) error(400);
  const icon = avatar?.icon ?? body.icon ?? old?.icon ?? 'initials';
  if (
    typeof icon !== 'string' ||
    (!avatar &&
      !agentIcon.test(icon) &&
      icon !== old?.icon &&
      !(avatarIcon.test(icon) && agents.some((a) => a.icon === icon)))
  )
    error(400);
  const id = old?.id ?? randomUUID();
  await db
    .transaction(async (tx) => {
      if (avatar) {
        await tx.query('insert into settings(key,value) values($1,$2) on conflict do nothing', [
          'agent-' + icon,
          JSON.stringify(avatar.png)
        ]);
      } else if (avatarIcon.test(icon)) {
        if (
          !(await tx.query('select key from settings where key=$1 for update', ['agent-' + icon]))
            .rows.length
        )
          error(409);
      }
      const changed = await tx.query(
        `insert into agents(id,name,slug,instructions,target,icon,role,scope,folder_id,builtin,summary,personality,connections)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      on conflict(id) do update set connections=excluded.connections,name=excluded.name, slug=excluded.slug, instructions=excluded.instructions, personality=excluded.personality,
        target=excluded.target, icon=excluded.icon, summary=excluded.summary, updated_at=now()
      where agents.deleted_at is null and agents.folder_id is not distinct from excluded.folder_id returning id`,
        [
          id,
          name.trim(),
          slug,
          instructions,
          JSON.stringify(target),
          icon,
          old?.role ?? 'custom',
          folder ? 'folder' : 'global',
          folder ?? null,
          !!old?.builtin,
          summary.trim(),
          personality.trim(),
          JSON.stringify(policy.data ?? null)
        ]
      );
      if (!changed.rows.length) error(409);
      if (old && old.icon !== icon && avatarIcon.test(old.icon)) {
        await tx.query(
          'delete from settings where key=$1 and not exists (select 1 from agents where icon=$2)',
          ['agent-' + old.icon, old.icon]
        );
      }
    })
    .catch((failure) => {
      if (failure?.code === '23505') error(409);
      throw failure;
    });
  if (
    old &&
    (old.name !== name.trim() ||
      old.instructions !== instructions ||
      (old.summary ?? '') !== summary.trim() ||
      (old.personality ?? '') !== personality.trim() ||
      old.target.profileId !== target.profileId ||
      old.target.cli !== target.cli ||
      old.target.mode !== target.mode ||
      (old.target.model ?? '') !== model ||
      (old.target.effort ?? '') !== effort)
  )
    await (await import('#lib/server/coordination.ts')).invalidateAgentCoordination([id]);
  return json({ id });
}
