import { desktopBoxAvailable } from '../live/desktop-box.ts';
import { available } from '@uuli/platform';
import type { AccessChoice, SpecialistTarget } from '@uuli/contract';
import { memory, type Tx } from '@uuli/memory';
import { z } from 'zod';
import { faster, supportsAuto, type ChatChoice } from '../../chats/models.ts';
import type { OrchestrationReview } from '../../permits/types.ts';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { ownWords } from '../chat/own-words.ts';
import { catalog, chatChoiceKey, checkedChoice, workerTarget } from '../chat-models.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { foundIn, typedOf, wordsOf } from '../live/consent.ts';
import { said, type LiveRead } from '../live/lines.ts';
import { restrictWorkerSession, sessionOf } from '../live/session.ts';
import { tainted } from '../live/taint.ts';
import { withPausedIdle, type LiveTurn } from '../live/turn.ts';
import { workerCommand } from '../live/worker-commands.ts';
import {
  activateWorkerPermissions,
  reviewWorkerPermissions,
  revokeWorkerPermissions,
  type WorkerPermissions
} from '../live/worker-grants.ts';
import { linked } from '../live/worktree.ts';
import { workers, type Worker } from './active.ts';
import { decide, event, locked, transition, type Run, type Step, type Task } from './engine.ts';
import { restoreWorkflowInputs } from './input.ts';
import { approvedProject, setRunMode } from './modes.ts';

const short = z.string().trim().min(1).max(160);
const text = z.string().trim().min(1).max(2000);
export const manageSchema = {
  action: z.enum([
    'stop',
    'grant_permissions',
    'set_mode',
    'advance_gate',
    'retry',
    'broadcast',
    'swap_worker'
  ]),
  scope: z
    .enum(['all', 'runs', 'failed', 'current'])
    .describe(
      'For stop, current selects this parent’s only active run. Use runs with runIds to choose a specific team.'
    ),
  runIds: z.array(short).min(1).max(100).optional(),
  because: text.optional(),
  reason: text.optional(),
  permissions: z
    .strictObject({
      autoSave: z.boolean().optional(),
      commands: z.boolean().optional(),
      commandPrefixes: z.array(short).min(1).max(20).optional()
    })
    .optional(),
  mode: z.enum(['plan', 'ask', 'edits', 'approve', 'auto']).optional(),
  stageRole: z.enum(['all', 'build']).optional(),
  restart: z.boolean().optional(),
  guidance: text.optional(),
  message: text.optional(),
  provider: short.optional(),
  profileId: short.optional(),
  model: short.optional(),
  effort: short.optional()
};
const actionFields: Record<OrchestrationReview['action'], string[]> = {
  stop: [],
  grant_permissions: ['permissions'],
  set_mode: ['mode', 'restart', 'stageRole'],
  broadcast: ['message'],
  advance_gate: [],
  retry: ['guidance'],
  swap_worker: ['provider', 'profileId', 'model', 'effort']
};
const schema = z.strictObject(manageSchema).refine((i) => {
  const fields = ['action', 'scope', 'runIds', 'because', 'reason', ...actionFields[i.action]];
  if (Object.keys(i).some((k) => !fields.includes(k))) return false;
  if ((i.scope === 'runs') !== !!i.runIds || (i.scope === 'failed' && i.action !== 'retry'))
    return false;
  if (i.scope === 'current' && i.action !== 'stop') return false;
  if (i.runIds && new Set(i.runIds).size !== i.runIds.length) return false;
  const p = i.permissions;
  if (i.action === 'grant_permissions')
    return !!(
      i.reason &&
      p &&
      (p.autoSave || p.commands) &&
      (!p.commandPrefixes || (p.commands && p.commandPrefixes.every((cmd) => !!workerCommand(cmd))))
    );
  if (p) return false;
  if (i.action === 'set_mode') return !!i.mode && (!i.restart || i.mode === 'auto');
  if (i.action === 'swap_worker') return !!(i.provider || i.profileId);
  if (i.action === 'retry') return i.scope !== 'all';
  if (i.action === 'broadcast') return !!(i.message && i.because);
  return true;
});
type Input = z.infer<typeof schema>;
const questions = {
  stop: ['Stop these runs?', 'Running workers will stop. Files already changed stay in place.'],
  grant_permissions: [
    'Grant scoped worktree permissions?',
    'Only the listed isolated worktrees. Matching pending reviews can resume now. No commits, pushes, deletes or secrets.'
  ],
  set_mode: [
    'Change worker mode?',
    'Applies to the selected active and upcoming stages. Faster modes allow automatic actions within Developer Mode.'
  ],
  advance_gate: [
    'Approve the next steps?',
    'The selected runs will advance past their current review gates.'
  ],
  retry: [
    'Retry these workers?',
    'Continue with the existing checkout. Earlier changes remain and work may repeat.'
  ],
  broadcast: [
    'Send guidance to these workers?',
    'This sends the same context to each active worker. It cannot approve a request.'
  ],
  swap_worker: [
    'Switch workers and retry?',
    'The new provider will receive the worker chat and task context. Any active attempt will stop. The replacement runs in Ask mode or stays in Plan mode.'
  ]
};

async function allowed(tx: Tx, turn: LiveTurn) {
  if (
    !turn.chat ||
    turn.closed ||
    turn.signal.aborted ||
    turn.guest ||
    workers.has(turn.chat) ||
    !(turn.handoffParent || turn.canStartChats)
  )
    return;
  const access = (
    await tx.query<{ value: AccessChoice }>("select value from settings where key='access'")
  ).rows[0]?.value;
  if (!access?.liveReads || access.privateMode || access.aiReadsText === false) return;
  const { rows } = await tx.query<TitledChat>(
    `select id,title,title_private,created_at from chats
    where id=$1 and archived_at is null and coalesce(context,'') not like 'handoff:%'
    and exists(select 1 from workflow_runs r where r.parent_chat_id=chats.id
      and r.folder_id is not distinct from chats.folder_id)`,
    [turn.chat]
  );
  if (rows.length && !(await markedPrivate(rows, tx)).size) return access;
}
export async function ownsRuns(turn: LiveTurn) {
  return !!(await allowed((await memory()).db, turn));
}
function quoted(turn: LiveTurn, i: Input) {
  return !!(
    i.because &&
    !tainted(turn) &&
    wordsOf(i.because).split(' ').length >= 3 &&
    ownWords(turn.typed).sentences.some((line) => line.includes(i.because!)) &&
    foundIn(typedOf(turn.typed), i.because)
  );
}

type Replacement = { target: SpecialistTarget; choice: ChatChoice; label: string };
async function replacement(i: Input, access: AccessChoice): Promise<Replacement> {
  const options = (await catalog()).profiles.filter(
    (p) =>
      (!i.profileId || p.id === i.profileId) &&
      (!i.provider || p.cli === i.provider) &&
      (supportsAuto(p.cli) || (p.cli === 'acp' && !p.chatOnly)) &&
      !p.signInId
  );
  const p = options[0];
  if (!access.agent || options.length !== 1) throw Error();
  const choice = await checkedChoice(
    { profile: p.id, override: { model: i.model ?? '', effort: i.effort ?? '' }, mode: 'ask' },
    'worker'
  );
  const { model, effort } = await workerTarget(access.agent, choice);
  return {
    choice,
    target: { profileId: p.id, cli: p.cli, model, effort, mode: 'ask' },
    label: [p.label, p.cli, model, effort].filter(Boolean).join(' · ')
  };
}
const stageOf = (r: Run) => r.stages[r.current_stage_index];
function affected(r: Run, i: Input) {
  if (i.action === 'advance_gate')
    return r.stages.slice(r.current_stage_index, r.current_stage_index + 2);
  if (i.action === 'set_mode' || i.action === 'grant_permissions')
    return r.stages
      .slice(r.current_stage_index)
      .filter((s) => i.action !== 'set_mode' || i.stageRole !== 'build' || s.role === 'build');
  return [stageOf(r)];
}
function isolated(s: Step) {
  return (
    ['new_worktree', 'shared_worktree'].includes(s.workspace?.mode) &&
    (!s.handoff || !!s.handoff.base || !!s.handoff.developer?.isolated)
  );
}
function active(t: Task) {
  const w = t.child_chat_id && workers.get(t.child_chat_id);
  if (
    w &&
    w.task.id === t.id &&
    w.run.id === t.run_id &&
    !w.modeChange &&
    w.controller &&
    !w.controller.signal.aborted
  )
    return w;
}
async function tasksFor(tx: Tx, r: Run) {
  return (
    await tx.query<Task>(
      `select * from workflow_tasks where run_id=$1 and stage_id=$2
    and stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2)
    order by id for update`,
      [r.id, stageOf(r).id]
    )
  ).rows;
}
function grantSession(t: Task) {
  const w = active(t);
  const s = t.child_chat_id && sessionOf(t.child_chat_id);
  if (
    !w ||
    !s ||
    !s.worktree ||
    w.turnSession !== s.id ||
    s.preset?.native ||
    s.folder !== t.workspace.checkout ||
    !linked(s.worktree)
  )
    return;
  return { w, s };
}
function retryable(t: Task & { escalation?: { providerFailure?: boolean } }) {
  return (
    ['failed', 'interrupted'].includes(t.status) ||
    (t.status === 'waiting_user' && t.escalation?.providerFailure === true)
  );
}

async function eligibility(tx: Tx, r: Run, i: Input, access: AccessChoice, tasks: Task[]) {
  if (r.stages[0]?.dependsOn && !['stop', 'retry'].includes(i.action))
    return 'Use the individual worker chat or review the step in Activity.';
  const stages = affected(r, i);
  if (!stages.length || stages.some((s) => !s?.workers?.length)) return 'No matching workers.';
  if (i.action === 'advance_gate')
    return r.status === 'waiting_gate' ? undefined : 'Not waiting at a gate.';
  if (i.action === 'stop') return;
  const children = tasks.flatMap((t) => (t.child_chat_id ? [t.child_chat_id] : []));
  if (children.length) {
    const { rows } = await tx.query<TitledChat>(
      `select id,title,title_private,created_at from chats
      where id=any($1::text[]) and archived_at is null and context=$2 and folder_id is not distinct from $3`,
      [children, 'handoff:' + r.parent_chat_id, r.folder_id]
    );
    if (rows.length !== children.length || (await markedPrivate(rows, tx)).size)
      return 'Worker chat unavailable.';
  }
  if (i.action === 'broadcast') {
    const running = tasks.filter((t) => t.status === 'running');
    if (!running.length || running.some((t) => !active(t)?.steer))
      return 'Live guidance unavailable.';
    return;
  }
  if (i.action === 'retry') {
    if (
      !['failed', 'interrupted', 'needs_user'].includes(r.status) ||
      !tasks.some(retryable) ||
      tasks.some((t) => t.status !== 'completed' && !retryable(t))
    )
      return 'No failed or interrupted attempt to retry.';
    return;
  }
  if (i.action === 'swap_worker') {
    const t = tasks[0];
    if (
      tasks.length !== 1 ||
      stages[0].workers.length !== 1 ||
      !(
        retryable(t) ||
        (r.status === 'running' && t.status === 'running' && active(t)?.turnSession)
      )
    )
      return 'Choose a single running, interrupted or failed worker.';
    if (t.status === 'running' && t.child_chat_id && sessionOf(t.child_chat_id)?.preset?.native)
      return 'Stop the native session first.';
    return;
  }
  if (
    i.action === 'set_mode' &&
    stages.some((s) => s.workers.some((w) => !supportsAuto(w.target.cli) || !w.target.profileId))
  )
    return 'The selected provider does not support this mode.';
  if (i.action === 'grant_permissions' || faster(i.mode)) {
    if (!access.liveWrites || stages.some((s) => !isolated(s)))
      return 'Requires file access and an isolated worktree.';
    if (i.action === 'grant_permissions') {
      if (stages.some((s) => s.workers.some((w) => w.target.mode === 'plan')))
        return 'Switch workers out of Plan mode first.';
      if (tasks.some((t) => t.status === 'running' && !grantSession(t)))
        return 'No managed isolated checkout available.';
    } else {
      for (const stage of stages) {
        try {
          await approvedProject(tx, r.folder_id, stage, access);
        } catch {
          return 'Requires Developer Mode on this isolated project.';
        }
      }
    }
  }
  if (
    i.action === 'set_mode' &&
    stages.includes(stageOf(r)) &&
    tasks.some((t) => t.status === 'running' && !active(t)?.turnSession)
  )
    return 'Worker session is starting or ending.';
  if (i.restart && !(stages.includes(stageOf(r)) && tasks.some((t) => t.status === 'running')))
    return 'No active worker to restart.';
}
type Reviewed = {
  run: Run;
  tasks: Task[];
  card: OrchestrationReview['runs'][number];
  grant?: WorkerPermissions;
};
async function review(tx: Tx, turn: LiveTurn, i: Input) {
  const access = await allowed(tx, turn);
  if (!access || !turn.chat) throw Error();
  const { rows } = await tx.query<Run>(
    `select r.* from workflow_runs r join chats p on p.id=r.parent_chat_id
    where r.parent_chat_id=$1 and r.folder_id is not distinct from p.folder_id
    and ($2::text[] is null or r.id=any($2::text[]))
    and r.status<>all($3::text[]) order by r.id for update of r`,
    [
      turn.chat,
      i.runIds ?? (turn.teamRun ? [turn.teamRun] : null),
      i.action === 'retry' || i.action === 'swap_worker'
        ? ['draft', 'cancelled', 'completed']
        : ['draft', 'cancelled', 'completed', 'failed']
    ]
  );
  if (i.runIds && rows.length !== i.runIds.length) throw Error();
  if (i.scope === 'current' && rows.length !== 1) return { entries: [], access };
  const entries: Reviewed[] = [];
  for (const run of rows) {
    if (!stageOf(run)?.workers?.length) continue;
    const tasks = await tasksFor(tx, run);
    const skip = await eligibility(tx, run, i, access, tasks);
    if (
      skip &&
      !i.runIds &&
      (i.action === 'retry' ||
        i.action === 'advance_gate' ||
        (i.action === 'broadcast' && !tasks.some((t) => t.status === 'running')))
    )
      continue;
    const labels = affected(run, i).flatMap((s) =>
      (s.workers ?? []).map((w) =>
        [s.name || s.id, w.id, w.target.cli, w.target.model, w.target.effort, w.target.mode]
          .filter(Boolean)
          .join(' · ')
      )
    );
    const card = { id: run.id, title: run.title, workers: labels, skip };
    const p = i.permissions;
    const grant =
      !skip && p
        ? reviewWorkerPermissions(
            turn.chat,
            run.folder_id ? (await resolvedFolder(tx, run.folder_id)).path : [],
            {
              selected: [],
              worktrees: true,
              autoSave: !!p.autoSave,
              commands: !!p.commands,
              commandPrefixes: p.commandPrefixes
            }
          )
        : undefined;
    entries.push({ run, tasks, card, grant });
  }
  return { entries, access };
}

async function grantPermissions(turn: LiveTurn, entries: Reviewed[]) {
  const { db } = await memory();
  const activate: (() => void)[] = [];
  await db.transaction(async (tx) => {
    if (!(await allowed(tx, turn))?.liveWrites) throw Error();
    for (const { run, grant, tasks } of entries) {
      const r = await locked(tx, run.id);
      if (
        !r ||
        !grant ||
        r.parent_chat_id !== turn.chat ||
        r.version !== run.version ||
        r.folder_id !== run.folder_id ||
        r.status !== run.status
      )
        throw Error();
      const current = await tasksFor(tx, r);
      if (!sameTasks(current, tasks)) throw Error();
      for (const t of current) {
        if (t.status !== 'running') continue;
        const checkout = grantSession(t);
        if (!checkout) throw Error();
        const { w, s } = checkout;
        activate.push(() => {
          if (active(t) !== w || !w.controller || !restrictWorkerSession(s.chat, s.id))
            throw Error();
          w.releaseGrant = activateWorkerPermissions(s, grant, w.controller.signal);
          if (!w.releaseGrant) throw Error();
        });
      }
      for (const stage of r.stages.slice(r.current_stage_index)) stage.permissions = grant;
      await tx.query(
        'update workflow_runs set stages=$2,version=version+1,updated_at=now() where id=$1',
        [r.id, JSON.stringify(r.stages)]
      );
      await event(tx, r.id, 'permissions_changed', {
        autoSave: grant.autoSave,
        commands: grant.commands,
        commandPrefixes: grant.commandPrefixes
      });
    }
  });
  for (const start of activate) start();
  for (const { run } of entries) await restoreWorkflowInputs(db, run.id);
}
function sameTasks(a: Task[], b: Task[]) {
  return (
    a.length === b.length &&
    a.every(
      (t, n) =>
        t.id === b[n].id &&
        t.status === b[n].status &&
        t.child_chat_id === b[n].child_chat_id &&
        t.workspace.checkout === b[n].workspace.checkout
    )
  );
}

async function retry(turn: LiveTurn, entry: Reviewed, i: Input, swap?: Replacement) {
  const { db } = await memory();
  const { run, tasks } = entry;
  let restart: Worker | undefined;
  const ok = await db.transaction(async (tx) => {
    const r = await locked(tx, run.id);
    if (
      !r ||
      r.version !== run.version ||
      r.parent_chat_id !== turn.chat ||
      r.status !== run.status ||
      !(await allowed(tx, turn))
    )
      return false;
    const stage = stageOf(r);
    const current = await tasksFor(tx, r);
    if (!sameTasks(current, tasks)) return false;
    for (const t of current) {
      if (t.status === 'completed') continue;
      if (swap) {
        const mode = t.target.mode === 'plan' ? 'plan' : 'ask';
        const target = { ...swap.target, mode } as SpecialistTarget;
        const choice = { ...swap.choice, mode } as ChatChoice;
        if (t.status === 'running') {
          restart = active(t);
          if (
            !restart?.turnSession ||
            !t.child_chat_id ||
            sessionOf(t.child_chat_id)?.id !== restart.turnSession
          )
            throw Error();
        }
        stage.workers[0].target = target;
        stage.targetOverride = target;
        delete stage.permissions;
        if (stage.handoff) stage.handoff.choice = choice;
        if (t.child_chat_id) {
          await tx.query(
            `insert into settings(key,value) values($1,$2)
            on conflict(key) do update set value=excluded.value`,
            [chatChoiceKey(t.child_chat_id), JSON.stringify(choice)]
          );
        }
        await tx.query('update workflow_runs set stages=$2 where id=$1', [
          r.id,
          JSON.stringify(r.stages)
        ]);
        await tx.query('update workflow_tasks set target=$2 where id=$1', [
          t.id,
          JSON.stringify(target)
        ]);
      }
      if (!restart) {
        if (!retryable(t)) throw Error();
        await tx.query(
          `update workflow_tasks set status='queued',finished_at=null,escalation=null,
          brief=brief || $2 where id=$1`,
          [t.id, i.guidance ? '\n\nParent guidance:\n' + i.guidance : '']
        );
      }
      await event(
        tx,
        r.id,
        swap ? 'worker_swapped' : 'worker_retry',
        { previous: t.target.cli, provider: swap?.target.cli },
        t.id
      );
    }
    await transition(tx, r, 'running');
    return true;
  });
  if (ok && swap) {
    for (const t of tasks)
      if (t.child_chat_id) {
        revokeWorkerPermissions([t.child_chat_id]);
        const s = sessionOf(t.child_chat_id);
        if (s?.worktree) restrictWorkerSession(s.chat, s.id);
      }
    // Let execute() release the old provider before admitting the same checkout again.
    if (restart) {
      restart.modeChange = 'restart';
      restart.restartSession = restart.turnSession;
      restart.controller?.abort();
    }
  }
  if (ok) await restoreWorkflowInputs(db, run.id);
  return ok;
}

async function approve(turn: LiveTurn, i: Input, entries: Reviewed[], swap?: Replacement) {
  const { action, mode, permissions, restart, stageRole, reason } = i;
  const direct =
    quoted(turn, i) &&
    ((i.scope === 'current' && entries.length === 1) ||
      (i.scope === 'runs' && i.runIds?.length === 1) ||
      /\b(?:all|every|everything)\b/i.test(i.because!)) &&
    !/\b(?:not|never|don't|except|unless|without|avoid|instead|shouldn't|wouldn't|can't|if|how)\b/i.test(
      wordsOf(turn.typed)
    );
  if (direct && action === 'stop' && /\b(?:stop|cancel|halt|end)\b/i.test(i.because!)) return true;
  const levels = { plan: 0, ask: 1, edits: 2, approve: 3, auto: 4 };
  if (
    direct &&
    action === 'set_mode' &&
    mode &&
    !restart &&
    wordsOf(i.because!).split(' ').includes(mode) &&
    entries.every(
      (e) =>
        e.card.skip ||
        affected(e.run, i).every(
          (s) =>
            (!faster(mode) || !s.permissions) &&
            s.workers.every((w) => levels[mode] < levels[w.target.mode])
        )
    )
  )
    return true;
  const chat = turn.chat!;
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    const [title, detail] = questions[action];
    return (
      (await withPausedIdle(turn, () =>
        askLocal(
          call,
          {
            title,
            detail,
            orchestration: {
              action,
              runs: entries.map((e) => e.card),
              reason,
              ...(action === 'set_mode' ? { mode, restart, stageRole: stageRole ?? 'all' } : {}),
              permissions: permissions && {
                ...permissions,
                commands: !!permissions.commands,
                autoSave: !!permissions.autoSave
              },
              target: swap?.label,
              guidance:
                action === 'broadcast' ? i.message : action === 'retry' ? i.guidance : undefined
            }
          },
          {},
          turn.signal
        )
      )) === true
    );
  } finally {
    closePermitCall(call);
  }
}
function result(entries: Reviewed[], changed: Set<string>): LiveRead {
  return {
    heading: 'Worker controls',
    actionOutcome: changed.size ? 'changed' : 'read',
    notes: [
      `${changed.size} runs updated.${changed.size < entries.length ? ' See skipped runs.' : ''}`
    ],
    lines: entries.map(({ card }) => ({
      cite: 'change:chats',
      text: '',
      passage: {
        passage: JSON.stringify({
          id: card.id,
          title: card.title,
          result: changed.has(card.id)
            ? 'updated'
            : (card.skip ?? 'Changed or unavailable. Check handoff_status before trying again.')
        }),
        mine: false,
        file: true,
        head: 'Run'
      }
    }))
  };
}
export async function manageHandoffs(turn: LiveTurn, input: unknown): Promise<LiveRead> {
  const parsed = schema.safeParse(input);
  if (!parsed.success || !turn.chat)
    return said('Check the action, scope, IDs and permissions. Use only safe command prefixes.');
  const i = parsed.data;
  if (turn.teamRun && i.runIds?.some((id) => id !== turn.teamRun))
    return said('You can only manage the current run from Team chat.');
  if (i.permissions?.commands && !available('live-commands') && !desktopBoxAvailable())
    return said(
      'Shell commands are unavailable on this computer. Request only the file permissions needed.'
    );
  if (
    i.action === 'broadcast' &&
    (!i.because || !turn.typed.includes(i.because) || !foundIn(typedOf(turn.typed), i.because))
  )
    return said('Quote the current user request before sending guidance.');
  const { db } = await memory();
  const parent = turn.chat;
  const changed = new Set<string>();
  try {
    const { entries, access } = await db.transaction((tx) => review(tx, turn, i));
    if (i.scope === 'current' && entries.length !== 1)
      return said(
        turn.teamRun
          ? 'This team has no active run. Nothing stopped.'
          : 'There is no single active team. Check handoff_status. If several are active, ask which team to stop. Nothing stopped.'
      );
    const eligible = entries.filter((e) => !e.card.skip);
    if (!eligible.length) return result(entries, changed);
    const swap = i.action === 'swap_worker' ? await replacement(i, access) : undefined;
    if (!(await approve(turn, i, entries, swap)))
      return said('No approval. Nothing changed. Do not retry.');
    const fresh = await allowed(db, turn);
    if (!fresh || (swap && JSON.stringify(swap) !== JSON.stringify(await replacement(i, fresh))))
      throw Error();
    const runs = eligible.map((e) => e.run);
    const confirmed = await db.transaction((tx) =>
      review(tx, turn, { ...i, scope: 'runs', runIds: runs.map((r) => r.id) })
    );
    if (
      confirmed.entries.length !== eligible.length ||
      confirmed.entries.some((e, n) => {
        const previous = eligible[n];
        return (
          e.card.skip ||
          e.run.id !== previous.run.id ||
          e.run.version !== previous.run.version ||
          !sameTasks(e.tasks, previous.tasks) ||
          JSON.stringify(e.card) !== JSON.stringify(previous.card)
        );
      })
    )
      throw Error();
    if (i.action === 'grant_permissions' || i.action === 'set_mode') {
      if (i.action === 'grant_permissions') await grantPermissions(turn, eligible);
      else
        await setRunMode(
          { runId: runs[0].id, mode: i.mode, restart: i.restart, stageRole: i.stageRole ?? 'all' },
          undefined,
          { parent, runs }
        );
      for (const r of runs) changed.add(r.id);
    } else {
      const { cancelRun, drain } = await import('./runtime.ts');
      for (const entry of eligible) {
        if (turn.signal.aborted || turn.closed) break;
        const { run: r, tasks } = entry;
        let ok = false;
        try {
          switch (i.action) {
            case 'stop':
              ok = await cancelRun(r.id, r.version, undefined, parent);
              break;
            case 'advance_gate':
              ok = await decide(db, r.id, r.version, 'advance', '');
              break;
            case 'swap_worker':
            case 'retry':
              ok = await retry(turn, entry, i, swap);
              break;
            case 'broadcast': {
              const deliveries = await Promise.all(
                tasks
                  .filter((t) => t.status === 'running')
                  .map((t) => active(t)?.steer?.(i.message!))
              );
              ok = deliveries.length > 0 && deliveries.every((d) => d === 'sent');
              if (!ok) entry.card.skip = 'Delivery uncertain. Do not resend.';
              break;
            }
          }
        } catch {
          entry.card.skip = 'Could not confirm. Check status before trying again.';
        }
        if (ok) changed.add(r.id);
      }
      if (changed.size && ['advance_gate', 'retry', 'swap_worker'].includes(i.action)) void drain();
    }
    return result(entries, changed);
  } catch {
    return said(
      'Check this chat’s runs, connected profiles and access with handoff_status. Do not retry automatically.'
    );
  }
}
