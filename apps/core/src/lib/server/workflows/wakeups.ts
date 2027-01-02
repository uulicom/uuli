import { activeBlocker } from '../../chats/review-findings.ts';
import { WorkflowError } from './errors.ts';
import { randomUUID } from 'node:crypto';
import { memory, type Tx } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { say, waiting } from '../chats.ts';
import { visibleRun } from './autonomy.ts';
import { locked, transition, type Run, type Task } from './store-types.ts';
import { workerPermissionsCurrent } from '../live/worker-grants.ts';

type Notice = {
  controller: AbortController;
  parent: string;
  run: string;
  items: Map<string, string>;
  timer?: NodeJS.Timeout;
  busy?: boolean;
};
type Packet = { parent: string; run: string; entries: string[]; finalReview?: boolean };
const reviewKey = 'parent-final-review';
// Keep pending timers and accepted packets across SSR module reloads.
// A queue made explicitly for a test still gets its own notices.
const wakeKey = Symbol.for('uuli.workerWakeups');
const host = globalThis as typeof globalThis & {
  [wakeKey]?: {
    packets: Map<string, Packet>;
    notices: Map<string, Notice>;
  };
};
const { packets, notices } = (host[wakeKey] ??= {
  packets: new Map<string, Packet>(),
  notices: new Map<string, Notice>()
});
export function coordinationPacket(parent: string, line?: string) {
  const packet = line && packets.get(line);
  return packet && packet.parent === parent ? packet : undefined;
}
export function createWakeQueue(
  thinking: (parent: string) => boolean,
  send: (packet: Packet, signal: AbortSignal, accepted: () => void) => Promise<void>,
  notices = new Map<string, Notice>()
) {
  function parentIdle(parent: string) {
    for (const notice of notices.values())
      if (notice.parent === parent && !notice.busy && !notice.timer) void deliver(notice);
  }
  function cancelWake(run: string, abort = false) {
    const item = notices.get(run);
    if (item) clearTimeout(item.timer);
    notices.delete(run);
    if (abort) item?.controller.abort();
  }
  function cancelParentWakes(chats: readonly string[]) {
    for (const item of notices.values())
      if (chats.includes(item.parent)) cancelWake(item.run, true);
  }
  function clearQuestion(run: string, id: string) {
    const notice = notices.get(run);
    if (!notice) return;
    notice.items.delete(id);
    if (!notice.busy && !notice.items.size) cancelWake(run);
  }
  function enqueueNotice(parent: string, run: string, id: string, body: string, delay = 1500) {
    const notice: Notice = notices.get(run) ?? {
      parent,
      run,
      items: new Map(),
      controller: new AbortController()
    };
    notices.set(run, notice);
    if (id !== reviewKey) notice.items.delete(reviewKey);
    notice.items.set(id, body);
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => {
      notice.timer = undefined;
      void deliver(notice);
    }, delay);
  }
  async function deliver(notice: Notice) {
    const { parent, run } = notice;
    if (notice.busy || thinking(parent) || notices.get(run) !== notice) return;
    notice.busy = true;
    const pending = new Map(notice.items);
    let sent = false;
    try {
      await send(
        {
          parent,
          run,
          entries: [...pending.values()],
          ...(pending.has(reviewKey) && { finalReview: true })
        },
        notice.controller.signal,
        () => {
          sent = true;
          for (const [id, value] of pending)
            if (notice.items.get(id) === value) notice.items.delete(id);
        }
      );
    } catch {
      // An archived parent or revoked scope must never retry a send.
      cancelWake(run);
    } finally {
      notice.busy = false;
      if (notices.get(run) === notice) {
        if (!notice.items.size) cancelWake(run);
        else if (!notice.timer && !thinking(parent)) {
          notice.timer = setTimeout(
            () => {
              notice.timer = undefined;
              void deliver(notice);
            },
            sent ? 0 : 1500
          );
        }
      }
    }
  }
  return {
    enqueueNotice,
    clearQuestion,
    cancelWake,
    cancelParentWakes,
    parentIdle,
    wakesIdle: () => notices.size === 0
  };
}
// A quiet team needs a decision from its parent. Only finish_run can sign off.
export async function needsFinalReview(tx: Tx, run: string, parent: string, retry: boolean) {
  const current = await locked(tx, run);
  if (!current || current.status !== 'running' || current.parent_chat_id !== parent) return false;
  const { rows } = await tx.query(
    `select 1 where exists(select 1 from workflow_tasks where run_id=$1)
     and not exists(select 1 from workflow_tasks where run_id=$1
       and status not in ('completed','failed','cancelled'))
     and not exists(select 1 from workflow_proposals where proposal->>'runId'=$1
       and status in ('draft','waiting','launching'))`,
    [run]
  );
  if (!rows.length) return false;
  if (!retry) return true;
  await transition(tx, current, 'interrupted');
  return false;
}

export const {
  enqueueNotice,
  clearQuestion,
  cancelWake,
  cancelParentWakes,
  parentIdle,
  wakesIdle
} = createWakeQueue(
  (parent) => waiting(parent).thinking,
  async (packet, signal, accepted) => {
    const { parent, run } = packet;
    const mem = await memory();
    const access = await mem.getSetting<AccessChoice>('access');
    const row = (
      await mem.db.query<Run>(
        "select * from workflow_runs where id=$1 and parent_chat_id=$2 and status not in ('completed','failed','cancelled','interrupted')",
        [run, parent]
      )
    ).rows[0];
    if (!row || !(await visibleRun(mem.db, row)) || signal.aborted) {
      cancelWake(run);
      return;
    }
    async function interruptIfSettled() {
      if (signal.aborted) return;
      // Resume rebuilds the coordination packet from the durable receipts.
      await mem.db.transaction(async (tx) => {
        const current = await locked(tx, run);
        if (signal.aborted || current?.status !== 'running' || current.parent_chat_id !== parent)
          return;
        const active = await tx.query(
          "select 1 from workflow_tasks where run_id=$1 and status not in ('completed','failed','cancelled') limit 1",
          [run]
        );
        if (!active.rows.length) await transition(tx, current, 'interrupted');
      });
      accepted();
    }
    const permissions = row.stages[0]?.permissions;
    if (
      !access?.liveReads ||
      access.privateMode ||
      access.aiReadsText === false ||
      !permissions ||
      !workerPermissionsCurrent(permissions, parent)
    ) {
      await interruptIfSettled();
      return;
    }
    if (
      packet.finalReview &&
      !(await mem.db.transaction((tx) => needsFinalReview(tx, run, parent, false)))
    ) {
      accepted();
      return;
    }
    let sent: string | undefined;
    try {
      const result = await say(parent, 'Review team updates and coordinate the next action.', {
        team: { run, nonce: randomUUID() },
        internalPrompt: true,
        signal,
        onAccepted(line) {
          sent = line;
          packets.set(line, packet);
        }
      });
      if (!sent) return;
      if (result === null || result?.reply.failed || result?.reply.trail?.stopped)
        throw new WorkflowError('provider_failed');
      accepted();
      const trail = result.reply.trail;
      if (
        signal.aborted ||
        notices.get(run)?.items.size !== 0 ||
        trail?.permissions?.length ||
        trail?.readAsks?.length ||
        trail?.invitation
      )
        return;
      const remind = await mem.db.transaction((tx) =>
        needsFinalReview(tx, run, parent, !!packet.finalReview)
      );
      if (remind && !signal.aborted && notices.get(run)?.items.size === 0)
        enqueueNotice(parent, run, reviewKey, 'All assignments have settled.');
    } catch {
      await interruptIfSettled();
    } finally {
      if (sent) packets.delete(sent);
    }
  },
  notices
);
export function workerProgress(task: Task, waiting = task.status === 'waiting_user') {
  // Follow-ups can retain a prior receipt until the next attempt settles.
  const settled = ['completed', 'failed', 'waiting_user', 'paused_quota'].includes(task.status);
  const receipt = settled ? task.receipt : null;
  const blockers =
    task.status === 'completed' && !task.workspace.supersededBy
      ? (receipt?.findings?.filter(activeBlocker).length ?? 0)
      : 0;
  const checks = receipt?.checks ?? [];
  const observed = checks.filter((c) => c.source === 'observed');
  return {
    attempt: task.stage_attempt,
    ...(blockers && {
      openBlockers: blockers,
      reviewerId: task.id,
      returnedTo: task.workspace.returnedTo
    }),
    decisionOwner: waiting
      ? 'user'
      : blockers ||
          ['failed', 'interrupted', 'waiting_orchestrator', 'paused_quota'].includes(task.status)
        ? 'parent'
        : undefined,
    supportedNextActions: waiting ? ['wait_for_user'] : receipt ? ['check_workers'] : [],
    evidence: receipt
      ? {
          observedPassed: observed.filter((c) => c.passed).length,
          observedFailed: observed.filter((c) => !c.passed).length,
          reportedPassed: checks.filter((c) => c.source !== 'observed' && c.passed).length,
          reportedFailed: checks.filter((c) => c.source !== 'observed' && !c.passed).length,
          linkedPullRequest: receipt.pullRequest
        }
      : undefined,
    previewVerified:
      task.status === 'completed' &&
      !task.workspace.supersededBy &&
      !!task.workspace.preview &&
      task.workspace.preview.attempt === task.stage_attempt &&
      task.workspace.preview.commit === task.workspace.snapshot?.commit,
    recovery:
      task.status === 'failed'
        ? {
            unstarted: !!task.workspace.unstarted,
            hasCheckoutRecord: !!task.workspace.checkout,
            recordedFiles: task.receipt?.changedFiles.length ?? 0,
            recordedChecks: task.receipt?.checks.length ?? 0,
            attempt: task.stage_attempt
          }
        : undefined,
    contextLeftPct: task.workspace.contextLeftPct ?? null,
    consecutiveFailures: task.workspace.consecutiveFailures ?? 0,
    selection: task.workspace.selection,
    supersededBy: task.workspace.supersededBy,
    revision: task.workspace.snapshot && {
      base: task.workspace.snapshot.baseCommit,
      commit: task.workspace.snapshot.commit,
      dirty: task.workspace.snapshot.dirty
    },
    inputs: task.workspace.inputs,
    rework: task.workspace.rework
  };
}
export function workerNotice(run: Run, task: Task) {
  const stage = run.stages.find((s) => s.id === task.stage_id);
  const r = task.receipt;
  return JSON.stringify({
    runId: run.id,
    workerId: task.id,
    ...workerProgress(task),
    recovery: task.workspace.recovery,
    who: stage?.workers[0].standIn?.name ?? stage?.workers[0].label ?? task.agent_id,
    label: stage?.name,
    status: task.status,
    branch: r?.branch,
    diff: r?.diff && { ...r.diff, files: r.diff.files.slice(0, 20), binary: r.diff.binary.length },
    summary: r?.summary.slice(0, 1500),
    ...(r &&
      r.summary.length > 1500 && {
        readMore: 'Call check_workers with resultFor ' + task.id + '.'
      }),
    parentAction: r?.parentAction,
    error: r?.error,
    question: r?.guidance
  });
}
export function notifyParent(run: Run, task: Task) {
  enqueueNotice(run.parent_chat_id, run.id, task.id, workerNotice(run, task));
}
