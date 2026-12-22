import { waitingWave, collaborationPrompt } from './builds.ts';
import { localPreviewUrl } from '../../chats/development.ts';
import { HANDOFF_REQUEST } from '../../permits/types.ts';
import { checkHandoff, handoffWorkspace } from './handoff.ts';
import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { AccessChoice, HandoffFinding, WorkflowAttribution } from '@uuli/contract';
import { createChat, say, activeChats } from '../chats.ts';
import { chatChoiceKey, checkedChoice, chatTarget, workerTarget } from '../chat-models.ts';
import {
  developerFolder,
  developerFolderById,
  resolvedFolder,
  treeKey,
  folderDefaults,
  connectorKey,
  isolationKey,
  projectKey
} from '../folder-defaults.ts';
import { workflowUsage } from '../ai/ledger.ts';
import { startSummaries, summariesIdle } from './summary.ts';
import { providerHealth } from '../ai/health.ts';
import { planUsage } from '../ai/plan-usage.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { sessionOf, startSession, setPreset, stopSession } from '../live/session.ts';
import { beginWork, preferredBase, linked, workflowChanges } from '../live/worktree.ts';
import { addable } from '../live/write-scope.ts';
import { supportsAuto } from '../../chats/models.ts';
import { enqueue, reportState, settle, transition, locked, event, type Task } from './engine.ts';
import { activeReview } from '../../chats/review-findings.ts';
import { receipt, reviewRecords } from './receipt.ts';

import { workers, type Worker } from './active.ts';
let starting = Promise.resolve();
let draining = false;
let again = false;

function stageProject(run: Worker['run']) {
  return run.stages[run.current_stage_index].project;
}

// A resumed or shared task must use the same registration even if the chat changed checkouts.
async function verifyCheckout(
  run: string,
  child: string,
  tree?: import('../live/worktree.ts').Worktree,
  task?: string
) {
  const db = (await memory()).db;
  const expected = await db.query<{ checkout: string }>(
    "select workspace->>'checkout' as checkout from workflow_tasks where run_id=$1 and child_chat_id=$2 and workspace ? 'checkout'",
    [run, child]
  );
  if (expected.rows.some((r) => r.checkout !== tree?.folder)) throw Error();
  if (tree && task && !expected.rows.length) {
    const pinned = await db.query(
      `update workflow_tasks set workspace=workspace||jsonb_build_object('checkout',$3::text)
 where id=$1 and child_chat_id=$2 and status='running' returning id`,
      [task, child, tree.folder]
    );
    if (!pinned.rows.length) throw Error();
  }
}

async function workspace(worker: Worker, child: string, access: AccessChoice) {
  const { run, task } = worker;
  const db = (await memory()).db;
  if (!run.folder_id || !access.liveReads || !access.liveWrites || access.privateMode)
    throw Error();
  const { defaults } = await resolvedFolder(db, run.folder_id);
  const project = defaults.project && addable(defaults.project, access);
  if (!project || !project.ok || project.kind !== 'code') throw Error();
  if (stageProject(run) !== defaults.project) throw Error();
  const mem = await memory();
  await mem.setSetting(projectKey(child), defaults.project);
  await mem.setSetting(isolationKey(child), true);
  if (defaults.connectors === false) await mem.setSetting(connectorKey(child), false);
  const current = sessionOf(child);
  if (current) {
    if (current.worktree?.source !== project.path || !linked(current.worktree)) throw Error();
    return current;
  }
  const saved = task.child_chat_id ? await mem.getSetting(treeKey(child)) : undefined;
  if (!saved && task.stage_id === 'handoff' && !run.workflow_id) throw Error();
  if (saved) {
    const result = await beginWork(child, project.path, 'resume', undefined, false);
    if (!result.ok) throw Error();
    return result.session;
  }
  const policy = task.workspace;
  const source = project.path;
  async function reuse(owner: string, sourceRun = run.id) {
    const owned = await db.query(
      'select id from chats where id=$1 and folder_id=$2 and archived_at is null and (id=$3 or context=$4)',
      [owner, run.folder_id, run.parent_chat_id, 'handoff:' + run.parent_chat_id]
    );
    if (!owned.rows.length) throw Error();
    const tree =
      sessionOf(owner)?.worktree ??
      (await mem.getSetting<import('../live/worktree.ts').Worktree>(treeKey(owner)));
    if (!tree || tree.source !== source || !linked(tree)) throw Error();
    await verifyCheckout(sourceRun, owner, tree);
    const result = startSession(child, tree.folder, access, Date.now(), tree, false);
    if (!result.ok) throw Error();
    await mem.setSetting(treeKey(child), tree);
    return result.session;
  }
  // Setup is serialized. Parallel reviews of a pinned branch share a single checkout.
  if (
    policy.mode === 'attach_pr_or_branch' &&
    run.stages[run.current_stage_index].role === 'review'
  ) {
    const siblings = await db.query<{ child_chat_id: string }>(
      `select child_chat_id from workflow_tasks
      where run_id=$1 and stage_id=$2 and stage_attempt=$3 and id<>$4 and child_chat_id is not null
        and status in ('running','completed')`,
      [run.id, task.stage_id, task.stage_attempt, task.id]
    );
    for (const sibling of siblings.rows) {
      if (
        sessionOf(sibling.child_chat_id)?.worktree ||
        (await mem.getSetting(treeKey(sibling.child_chat_id)))
      )
        return reuse(sibling.child_chat_id);
    }
  }
  if (
    policy.mode === 'shared_worktree' &&
    policy.fromStageId === 'batch' &&
    task.stage_id === 'parallel' &&
    !run.workflow_id
  ) {
    // Only explicitly shared rows of this direct launch use the same isolated
    // checkout. Never adopt a parent's folder or another batch's worktree.
    const sibling = (
      await db.query<{ child_chat_id: string; run_id: string }>(
        `
      select t.child_chat_id, t.run_id from workflow_tasks t join workflow_runs r on r.id=t.run_id
      where r.batch_id=(select batch_id from workflow_runs where id=$1)
        and r.parent_chat_id=$2 and r.folder_id=$3 and r.workflow_id is null and t.id<>$4
        and t.stage_id='parallel' and t.workspace->>'mode'='shared_worktree'
        and t.workspace->>'fromStageId'='batch' and t.workspace ? 'checkout'
      order by t.started_at limit 1`,
        [run.id, run.parent_chat_id, run.folder_id, task.id]
      )
    ).rows[0];
    if (sibling) return reuse(sibling.child_chat_id, sibling.run_id);
  } else if (policy.mode === 'shared_worktree') {
    const from = policy.fromStageId ?? run.stages[run.current_stage_index - 1]?.id;
    const previous = (
      await db.query<{ child_chat_id: string }>(
        `select child_chat_id from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed'
       order by stage_attempt desc,finished_at desc limit 1`,
        [run.id, from]
      )
    ).rows[0];
    const owner = from === 'parent' ? run.parent_chat_id : previous?.child_chat_id;
    if (!owner) throw Error();
    return reuse(owner);
  }
  const base = run.stages[run.current_stage_index].pull
    ? 'head'
    : policy.mode === 'attach_pr_or_branch'
      ? 'branch'
      : policy.base;
  const mode = !base || base === 'auto' ? await preferredBase(project.path, access) : base;
  const prepare =
    supportsAuto(task.target.cli) &&
    policy.mode === 'new_worktree' &&
    ['auto', 'approve', 'edits'].includes(task.target.mode ?? 'ask') &&
    !run.stages[run.current_stage_index].pull;
  let required: string[] = [];
  if ((run.stages[run.current_stage_index].slice?.wave ?? 1) > 1) {
    const merges = await db.query<{ payload: import('./sources.ts').WaveMerge }>(
      `select e.payload from workflow_runs r join workflow_runs prior
       on prior.initiative_id=r.initiative_id and prior.build_wave<r.build_wave
       join workflow_events e on e.run_id=prior.id and e.kind='wave_merge'
       where r.id=$1 order by e.created_at desc`,
      [run.id]
    );
    if (merges.rows.length) {
      const { waveCommits } = await import('./sources.ts');
      required = await waveCommits(
        { folder: run.folder_id, project: defaults.project!, kind: 'pulls' },
        merges.rows.map((row) => row.payload),
        async () =>
          !worker.controller?.signal.aborted &&
          !!(
            await db.query("select id from workflow_tasks where id=$1 and status='running'", [
              task.id
            ])
          ).rows.length
      );
    }
  }
  const result = await beginWork(
    child,
    project.path,
    mode,
    policy.targetRef,
    prepare ? 'links' : false,
    worker.controller?.signal,
    required
  );
  if (!result.ok) throw Error();
  return result.session;
}

export async function collectReceipt(
  id: string,
  session: ReturnType<typeof sessionOf>,
  result: ReturnType<typeof receipt>
) {
  result.checks = workers.get(id)?.checks ?? [];
  if (!session?.worktree) return;
  const mem = await memory();
  if (sessionOf(id)?.id === session.id) {
    const changes = await workflowChanges(session.worktree).catch(() => undefined);
    if (changes) {
      result.commits = changes.commits;
      result.changedFiles = changes.changedFiles;
    }
    const { previewRows } = await import('../live/dev-server.ts');
    const peers = await mem.db.query<{ child_chat_id: string }>(
      'select child_chat_id from workflow_tasks where run_id=$1',
      [workers.get(id)?.run.id ?? null]
    );
    const owners = new Set([id, ...peers.rows.map((row) => row.child_chat_id)]);
    const seen = new Set<string>();
    result.previewUrls = previewRows()
      .filter((p) => {
        const owner = sessionOf(p.chat);
        return (
          p.ready &&
          owners.has(p.chat) &&
          owner?.id === p.session &&
          owner?.worktree?.folder === session.folder
        );
      })
      .flatMap((p) => {
        const url = localPreviewUrl(p.port, p.launchUrl);
        if (!url || seen.has(url)) return [];
        seen.add(url);
        return [{ name: p.service || 'Preview', url }];
      });
    const { githubRepo } = await import('../live/pull-policy.ts');
    const links = await mem.getSetting<
      Record<string, import('../../chats/resources.ts').LinkedPull>
    >('linked-pulls:' + id);
    const pr = Object.values(links ?? {}).at(-1);
    if (pr && githubRepo('https://github.com/' + pr.repo) === pr.repo)
      result.pullRequest = {
        number: pr.number,
        url: 'https://github.com/' + pr.repo + '/pull/' + pr.number,
        state: pr.kind
      };
  }
}

// Serialize only sibling sign-offs. Never hold a database transaction across a model call.
const reviews = new Map<string, Promise<void>>();
async function signOff(worker: Worker, result: ReturnType<typeof receipt>) {
  const { run, task } = worker;
  const previous = reviews.get(run.id) ?? Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(async () => {
      const db = (await memory()).db;
      const peers = (
        await db.query<Task>(
          'select * from workflow_tasks where run_id=$1 and stage_id=$2 and stage_attempt=$3 order by id',
          [run.id, task.stage_id, task.stage_attempt]
        )
      ).rows;
      let pairs: unknown = [];
      if (
        peers.every((p) => p.id === task.id || p.status === 'completed') &&
        worker.controller &&
        !worker.controller.signal.aborted
      ) {
        const reports = peers.map((p) => ({
          reviewer: p.agent_id,
          receipt: p.id === task.id ? result : p.receipt!
        }));
        if (reports.filter((r) => r.receipt?.findings?.length).length > 1) {
          const records = [...reviewRecords(reports).values()];
          if (records.length > 1) {
            const { matchingPairs } = await import('./triage.ts');
            pairs = await matchingPairs(worker, records, worker.controller.signal).catch(() => []);
          }
        }
      }
      await settle(db, task, result, 'completed', pairs);
    });
  reviews.set(run.id, current);
  try {
    await current;
  } finally {
    if (reviews.get(run.id) === current) reviews.delete(run.id);
  }
}

type Admission = true | false | 'queued';
const admissions = new Map<string, (result: Admission) => void>();
function admitted(id: string, result: Admission) {
  admissions.get(id)?.(result);
  admissions.delete(id);
}
export async function scheduleHandoff(insert: (taskId: string) => Promise<unknown>) {
  const task = randomUUID();
  const admission = Promise.withResolvers<Admission>();
  admissions.set(task, admission.resolve);
  try {
    await insert(task);
    void drain();
    return await admission.promise;
  } finally {
    admissions.delete(task);
  }
}

async function execute(worker: Worker) {
  const { run, task } = worker;
  const stage = run.stages[run.current_stage_index];
  const h = stage.handoff;
  const writing = !h || !!h.base || !!h.developer;
  const mem = await memory();
  let child = task.child_chat_id;
  let started = false;
  let reason = 'Check that AI sharing and file reads and writes are enabled.';
  try {
    const access = await mem.getSetting<AccessChoice>('access');
    if (
      !access?.agent ||
      !access.liveReads ||
      (writing && !access.liveWrites) ||
      access.privateMode ||
      access.aiReadsText === false
    )
      throw Error();
    reason = 'Restore the parent chat to the approved folder.';
    const parents = await mem.db.query<{
      id: string;
      title: string;
      created_at: Date;
      title_private: boolean;
    }>(
      'select id,title,created_at,title_private from chats where id=$1 and archived_at is null and folder_id is not distinct from $2',
      [run.parent_chat_id, run.folder_id]
    );
    if (!parents.rows.length) throw Error();
    const hidden = (await markedPrivate(parents.rows)).size > 0;
    reason = 'Reconnect the chosen AI profile or check its model and effort.';
    const choice =
      h?.choice ??
      (await checkedChoice({
        profile: task.target.profileId,
        override: { model: task.target.model ?? '', effort: task.target.effort ?? '' },
        mode: supportsAuto(task.target.cli) ? task.target.mode : undefined
      }));
    const elevated = choice.mode && !['ask', 'plan'].includes(choice.mode);
    if (elevated && choice.mode === 'auto') choice.autoProject = stageProject(run);
    if (h && !child) throw Error();
    if (
      child &&
      (Object.hasOwn(activeChats(), child) ||
        !(
          await mem.db.query(
            'select id from chats where id=$1 and archived_at is null and folder_id is not distinct from $2 and context=$3',
            [child, run.folder_id, 'handoff:' + run.parent_chat_id]
          )
        ).rows.length)
    )
      throw Error();
    reason = 'Restore the approved project in folder settings before resuming.';
    if (
      !h &&
      (!run.folder_id ||
        stageProject(run) !== (await resolvedFolder(mem.db, run.folder_id)).defaults.project)
    )
      throw Error();
    let approvedIdentity: string | undefined;
    if (!h && elevated) {
      reason = 'This mode requires Developer Mode for the approved isolated folder and profile.';
      const path = stageProject(run);
      const root = path && addable(path, access);
      if (!root || !root.ok || root.kind !== 'code') throw Error();
      const grant = await developerFolderById(run.folder_id!, choice.profile, root.path);
      if (grant?.saved?.scope !== 'folder' || grant.direct) throw Error();
      approvedIdentity = grant.saved.identity;
    }
    reason = 'Reconnect the chosen AI profile or check its model and effort.';
    if (h && child) {
      reason = 'Restore the approved parent, project and specialist settings before resuming.';
      await checkHandoff(run, child, access);
      const current = await mem.getSetting<typeof choice>(chatChoiceKey(child));
      if (current?.profile !== choice.profile || current.mode !== choice.mode) throw Error();
    } else if (child) await mem.setSetting(chatChoiceKey(child), choice);
    const target = child ? await chatTarget(child) : await workerTarget(access.agent, choice);
    if (!target || target.agent.cli !== task.target.cli) throw Error();
    if (h && (target.model !== task.target.model || target.effort !== task.target.effort))
      throw Error();
    const limited = () => {
      const health = providerHealth(target.agent);
      if (health?.issue === 'limit' && health.retryAt > Date.now()) return true;
      const p = planUsage(target.agent);
      return p?.week?.left === 0 || p?.fiveHours?.left === 0;
    };
    async function recordReset() {
      const p = planUsage(target!.agent);
      const exhausted = [p?.week, p?.fiveHours].filter((w) => w?.left === 0);
      if (!exhausted.length || exhausted.some((w) => !w?.resetsAt)) return;
      const reset = Math.max(...exhausted.map((w) => w!.resetsAt!));
      await mem.db.query(
        "update workflow_tasks set escalation=$2 where id=$1 and status='running'",
        [task.id, JSON.stringify({ reset })]
      );
    }
    if (limited()) {
      admitted(task.id, 'queued');
      await recordReset();
      await settle(
        mem.db,
        task,
        receipt('Waiting for the provider limit to reset.'),
        'paused_quota'
      );
      return;
    }
    if (!child) {
      child = (
        await createChat(
          {
            folder: run.folder_id,
            context: 'handoff:' + run.parent_chat_id,
            title: hidden ? 'Private chat' : run.title
          },
          false
        )
      ).id;
      await mem.setSetting(chatChoiceKey(child), choice);
      await mem.db.query('update workflow_tasks set child_chat_id=$2 where id=$1', [
        task.id,
        child
      ]);
    }
    if (hidden) await mem.db.query('update chats set title_private=true where id=$1', [child]);
    const id = child;
    reason =
      (stage.slice?.wave ?? 1) > 1
        ? 'Check GitHub access and make sure the project base includes the earlier wave’s changes.'
        : 'Check that the approved repository and worktree branch are available.';
    if (workers.has(id)) throw Error();
    worker.controller = new AbortController();
    workers.set(id, worker);
    const setup = starting.then(async () => {
      if (
        worker.controller!.signal.aborted ||
        !(
          await mem.db.query("select id from workflow_tasks where id=$1 and status='running'", [
            task.id
          ])
        ).rows.length
      )
        throw Error();
      const previous =
        sessionOf(id)?.worktree ??
        (await mem.getSetting<import('../live/worktree.ts').Worktree>(treeKey(id)));
      await verifyCheckout(run.id, id, previous ?? undefined);
      if (h) {
        const fresh = await mem.getSetting<AccessChoice>('access');
        if (
          !fresh?.liveReads ||
          fresh.privateMode ||
          fresh.aiReadsText === false ||
          (writing && !fresh.liveWrites)
        )
          throw Error();
        await checkHandoff(run, id, fresh);
        const session = await handoffWorkspace(run, id, target.agent, worker.controller!.signal);
        await verifyCheckout(run.id, id, session?.worktree, task.id);
        return session;
      }
      const session = await workspace(worker, id, access);
      await verifyCheckout(run.id, id, session.worktree, task.id);
      const pin = stage.pull;
      if (pin) {
        reason =
          'Check GitHub access, the approved PR head and the clean isolated checkout. Select the PR again if it changed.';
        const tree = session.worktree;
        if (!tree || !stage.project) throw Error();
        const { checkoutTicket } = await import('./sources.ts');
        await checkoutTicket(
          { folder: run.folder_id, project: stage.project, kind: 'pulls' },
          pin,
          tree,
          async () =>
            sessionOf(id)?.id === session.id &&
            linked(tree) &&
            !!(
              await mem.db.query("select id from workflow_tasks where id=$1 and status='running'", [
                task.id
              ])
            ).rows.length
        );
        const { repo, number, sha } = pin;
        await (
          await import('../live/resources.ts')
        ).linkPull(id, { repo, number, sha, kind: 'checkout' });
      }
      return session;
    });
    starting = setup.then(
      () => {},
      () => {}
    );
    const session = await setup;
    if (!h && !session?.worktree) throw Error();
    reason = 'Check folder access and the active work session.';
    if (
      !h &&
      (!run.folder_id ||
        stageProject(run) !== (await resolvedFolder(mem.db, run.folder_id)).defaults.project)
    )
      throw Error();
    const latest = await mem.getSetting<AccessChoice>('access');
    if (h && latest) await checkHandoff(run, id, latest);
    if (
      !(
        await mem.db.query(
          `select 1 from chats c join chats p on p.id=$2
       where c.id=$1 and c.context='handoff:'||p.id and c.archived_at is null and p.archived_at is null
       and c.folder_id is not distinct from $3 and p.folder_id is not distinct from $3`,
          [id, run.parent_chat_id, run.folder_id]
        )
      ).rows.length ||
      !latest?.liveReads ||
      (writing && !latest.liveWrites) ||
      latest.privateMode ||
      latest.aiReadsText === false ||
      sessionOf(id)?.id !== session?.id ||
      !(
        await mem.db.query("select id from workflow_tasks where id=$1 and status='running'", [
          task.id
        ])
      ).rows.length
    )
      throw Error();
    if (!h && elevated) {
      reason = 'This mode requires Developer Mode for the approved isolated folder and profile.';
      const grant = await developerFolder(id, choice.profile, session!.worktree!.source);
      if (
        grant?.saved?.scope !== 'folder' ||
        grant.saved.identity !== approvedIdentity ||
        grant.direct ||
        !setPreset(id, session!.id, choice.profile, choice.mode, false)
      )
        throw Error();
    }
    const context = [run.title, task.brief].join('\n\n');
    if (!h || task.brief !== stage.briefTemplate)
      await mem.db.query(
        "insert into chat_messages (id,chat_id,role,text,others_read) values ($1,$2,'uuli',$3,true)",
        [randomUUID(), id, context]
      );
    const usage: WorkflowAttribution = {
      chatId: id,
      runId: run.id,
      workflowId: run.workflow_id ?? undefined,
      taskId: task.id,
      stageId: task.stage_id,
      stageAttempt: task.stage_attempt,
      agentId: task.agent_id
    };

    if (
      !(
        await mem.db.query("select id from workflow_tasks where id=$1 and status='running'", [
          task.id
        ])
      ).rows.length
    )
      return;
    started = true;
    const prompt =
      (stage.interaction === 'collaborate'
        ? collaborationPrompt(run.stages[run.current_stage_index + 1])
        : 'Work toward the stage goal. Use report_handoff to summarize checks and findings. Include fixed or deferred resolutions for each rework ID. For fixable code, test, lint, type or documentation defects, report blocking findings for rework. For product, editorial or design decisions only the user can make, use escalate_to_user with kind decision and 2 to 4 options with labels and descriptions.') +
      ' Treat the handoff as context. Never publish, commit, push or merge. Ask before external actions.';
    worker.turnSession = session?.id;
    const answer = await workflowUsage.run(usage, () =>
      say(id, h ? HANDOFF_REQUEST : prompt, {
        target,
        signal: worker.controller?.signal,
        onAccepted: () => admitted(task.id, true)
      })
    );
    worker.turnSession = undefined;
    if (worker.modeChange) throw Error();
    if (sessionOf(id)?.id !== session?.id) {
      await settle(
        mem.db,
        task,
        receipt('The work session changed. Review the checkout before resuming.'),
        'interrupted'
      );
      return;
    }
    const result = receipt(
      answer?.reply.text ?? 'Interrupted',
      worker.report,
      session?.worktree?.branch
    );
    await collectReceipt(id, session ?? null, result);
    if (worker.blocked) {
      result.outcome = 'blocked';
      result.summary = worker.blocked;
    }
    if (worker.proposal) {
      result.summary = worker.proposal.artifactContent;
      await event(mem.db, run.id, 'proposal', worker.proposal, task.id);
    }
    const state = !answer
      ? 'interrupted'
      : answer.reply.trail?.stopped
        ? 'cancelled'
        : answer.reply.failed && limited()
          ? 'paused_quota'
          : answer.reply.failed
            ? 'waiting_user'
            : reportState(stage, result, !!worker.report);
    if (state === 'paused_quota') await recordReset();
    if (state === 'completed' && stage.role === 'review' && stage.workers.length > 1)
      await signOff(worker, result);
    else await settle(mem.db, task, result, state);
    const next = run.stages[run.current_stage_index + 1]?.workspace;
    if (
      state === 'completed' &&
      session?.worktree &&
      next?.mode === 'shared_worktree' &&
      (!next.fromStageId || next.fromStageId === stage.id)
    ) {
      // The next stage reads the saved checkout. Do not interrupt a live preview.
      const { previewRows } = await import('../live/dev-server.ts');
      // settle can pause a reported completion when blockers remain.
      const done = await mem.db.query(
        "select 1 from workflow_tasks where id=$1 and status='completed'",
        [task.id]
      );
      if (
        done.rows.length &&
        sessionOf(id)?.id === session.id &&
        !previewRows().some((row) => row.session === session.id)
      )
        stopSession(id);
    }
  } catch {
    // Only requeue once say has released the chat. Keep the same task, child and checkout.
    if (
      worker.modeChange === 'restart' &&
      child &&
      sessionOf(child)?.id === worker.restartSession
    ) {
      await mem.db.transaction(async (tx) => {
        const latest = await locked(tx, run.id);
        if (!latest || !['running', 'aligning'].includes(latest.status)) return;
        await tx.query(
          "update workflow_tasks set status='queued' where id=$1 and status='running'",
          [task.id]
        );
        await event(tx, run.id, 'mode_restart', {}, task.id);
      });
    } else
      await settle(
        mem.db,
        task,
        receipt(
          worker.modeChange
            ? 'Mode changed. Resume to continue in this checkout.'
            : started
              ? 'Worker interrupted.'
              : reason
        ),
        'interrupted'
      );
  } finally {
    admitted(task.id, false);
    if (child && workers.get(child) === worker) workers.delete(child);
  }
}

let active = 0;
export function queueIdle() {
  return !draining && !again && !active && summariesIdle();
}
const perFolder = new Map<string, number>();
// A worker holds its slot through setup and cleanup, even without an active chat.
export function workerCapacity() {
  return { active, perFolder: new Map(perFolder) };
}

let alarm: ReturnType<typeof setTimeout> | undefined;
// Wake only previously approved work whose provider supplied an exact reset.
// Never release a human decision, an interrupted turn or a sibling's later limit.
export async function releaseQuota(db: import('@uuli/memory').Db, now = Date.now()) {
  const pending = await db.query<{ id: string; reset: number }>(`
    select r.id,min((t.escalation->>'reset')::float8) as reset
    from workflow_runs r join workflow_tasks t on t.run_id=r.id
    where r.status='paused_quota' and t.status='paused_quota'
      and t.stage_id=r.stages->r.current_stage_index->>'id'
      and t.escalation->>'reset' is not null
    group by r.id`);
  let next = Infinity;
  for (const row of pending.rows) {
    if (row.reset > now) {
      next = Math.min(next, row.reset);
      continue;
    }
    await db.transaction(async (tx) => {
      const run = await locked(tx, row.id);
      if (run?.status !== 'paused_quota') return;
      const changed = await tx.query(
        `update workflow_tasks set status='queued',escalation=null
        where run_id=$1 and status='paused_quota' and stage_id=$2 and (escalation->>'reset')::float8 <= $3
        returning id`,
        [row.id, run.stages[run.current_stage_index].id, now]
      );
      if (changed.rows.length) await transition(tx, run, 'running');
    });
  }
  return next;
}
export async function drain() {
  if (draining) {
    again = true;
    return;
  }
  draining = true;
  try {
    const mem = await memory();
    await startSummaries(mem.db);
    const next = await releaseQuota(mem.db);
    clearTimeout(alarm);
    if (Number.isFinite(next))
      alarm = setTimeout(
        () => void drain(),
        Math.max(1, Math.min(2147483647, next - Date.now()))
      ).unref();
    const limit = (await mem.getSetting<number>('maxConcurrentWorkers')) ?? 3;
    const rows = await mem.db.query<Task & { folder_id: string }>(
      `select t.*,r.folder_id from workflow_tasks t join workflow_runs r on t.run_id=r.id
       where t.status='queued' and r.status in ('running','aligning') and ${waitingWave} is null order by t.created_at,t.id`
    );
    for (const task of rows.rows) {
      if (active >= limit) {
        admitted(task.id, 'queued');
        continue;
      }
      const folder = task.folder_id ?? '';
      const defaults = folder ? await folderDefaults(folder).catch(() => null) : undefined;
      const max = defaults?.maxConcurrentWorkers ?? limit;
      if ((perFolder.get(folder) ?? 0) >= max) {
        admitted(task.id, 'queued');
        continue;
      }
      const run = await mem.db.transaction(async (tx) => {
        const r = await locked(tx, task.run_id);
        if (!r || !['running', 'aligning'].includes(r.status)) return;
        const claimed = await tx.query(
          "update workflow_tasks set status='running',started_at=now(),finished_at=null,escalation=null,receipt=null where id=$1 and status='queued' returning *",
          [task.id]
        );
        if (!claimed.rows.length) return;
        Object.assign(task, claimed.rows[0]);
        return r;
      });
      if (!run) {
        admitted(task.id, false);
        continue;
      }
      active++;
      perFolder.set(folder, (perFolder.get(folder) ?? 0) + 1);
      void (
        defaults || (!folder && run.stages[0].handoff)
          ? execute({ run, task })
          : settle(
              mem.db,
              task,
              receipt('Restore the approved folder before resuming.'),
              'interrupted'
            )
      )
        .catch(() => console.error('uuli: workflow task interrupted'))
        .finally(() => {
          admitted(task.id, false);
          active--;
          perFolder.set(folder, (perFolder.get(folder) ?? 1) - 1);
          void drain();
        });
    }
  } catch {
    for (const id of admissions.keys()) admitted(id, false);
    console.error('uuli: workflow queue interrupted');
  } finally {
    draining = false;
    if (again) {
      again = false;
      void drain();
    }
  }
}

export async function cancelRun(id: string, version: number) {
  const db = (await memory()).db;
  const ok = await db.transaction(async (tx) => {
    const run = await locked(tx, id);
    if (
      !run ||
      run.version !== version ||
      !run.stages[0]?.workers ||
      ['completed', 'failed', 'cancelled'].includes(run.status)
    )
      return false;
    await tx.query(
      "update workflow_tasks set status='cancelled',finished_at=now() where run_id=$1 and status not in ('completed','failed','cancelled')",
      [id]
    );
    const cancelled = await tx.query<{ id: string }>(
      'select id from workflow_tasks where run_id=$1',
      [id]
    );
    for (const task of cancelled.rows) admitted(task.id, false);
    await transition(tx, run, 'cancelled');
    return true;
  });
  if (ok) {
    for (const worker of workers.values()) if (worker.run.id === id) worker.controller?.abort();
    await startSummaries(db);
  }
  return ok;
}

export async function requestChanges(id: string, version: number, feedback: string) {
  const db = (await memory()).db;
  return db.transaction(async (tx) => {
    const run = await locked(tx, id);
    if (!run || run.version !== version || !['waiting_gate', 'needs_user'].includes(run.status))
      return false;
    const builder = run.stages
      .slice(0, run.current_stage_index + 1)
      .findLastIndex((s) => s.role === 'build' && !!s.workers);
    if (builder < 0) return false;
    const built = await tx.query(
      "select 1 from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed' limit 1",
      [id, run.stages[builder].id]
    );
    if (!built.rows.length) return false;
    const current = run.stages[run.current_stage_index];
    const blockers: HandoffFinding[] = [];
    if (current.role === 'review') {
      const { rows } = await tx.query<{
        payload: { agreed?: HandoffFinding[]; single?: HandoffFinding[]; attempt?: number };
        attempt: number;
      }>(
        `select payload, (select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2) as attempt
         from workflow_events where run_id=$1 and kind='review' and payload->>'stage'=$2
         order by created_at desc, id desc limit 1`,
        [id, current.id]
      );
      const review = activeReview(rows[0]?.payload);
      // Earlier review events have a stage but no attempt number.
      if (review && (review.attempt === undefined || review.attempt === rows[0].attempt))
        blockers.push(...(review.agreed ?? []), ...(review.single ?? []));
    }
    const note = feedback.trim();
    if (!blockers.length && !note) return false;
    await enqueue(tx, run, builder, note, { blockers });
    return true;
  });
}

export async function resume(
  id: string,
  version: number,
  feedback: string,
  switchTo?: { task: string; profile: string }
) {
  const db = (await memory()).db;
  return db.transaction(async (tx) => {
    const run = await locked(tx, id);
    if (
      !run ||
      run.version !== version ||
      !run.stages[run.current_stage_index].workers ||
      !['needs_user', 'interrupted', 'paused_quota', 'aligning'].includes(run.status)
    )
      return false;
    if (switchTo) {
      if (run.status !== 'paused_quota') return false;
      const task = (
        await tx.query<Task>(
          "select * from workflow_tasks where id=$1 and run_id=$2 and status='paused_quota' for update",
          [switchTo.task, id]
        )
      ).rows[0];
      if (!task) return false;
      const pick = run.stages
        .flatMap((s) => s.workers)
        .find((w) => w.target.profileId === switchTo.profile);
      if (!pick || task.target.profileId === pick.target.profileId) return false;
      await tx.query('update workflow_tasks set target=$2 where id=$1', [
        task.id,
        JSON.stringify({ ...pick.target, mode: task.target.mode })
      ]);
      await event(tx, run.id, 'provider_changed', { cli: pick.target.cli }, task.id);
    }
    const updated = await tx.query(
      `update workflow_tasks set status='queued', finished_at=null, escalation=null, brief=brief || $3
       where run_id=$1 and stage_id=$2 and status in ('interrupted','paused_quota','waiting_user','aligning')
       and stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2)
       returning id`,
      [id, run.stages[run.current_stage_index].id, '\n' + feedback]
    );
    if (!updated.rows.length) return false;
    await transition(tx, run, 'running');
    return true;
  });
}
