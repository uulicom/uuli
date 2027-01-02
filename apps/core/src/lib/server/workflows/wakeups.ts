import { activeBlocker } from '../../chats/review-findings.ts';
import { WorkflowError } from './errors.ts';
import { randomUUID } from 'node:crypto';
import { saveWake, claimWakes, finishWakes, recoverWakes, reviewKey } from './wake-store.ts';
import { memory, type Db, type Tx } from '@uuli/memory';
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
type Packet = {
  parent: string;
  run: string;
  entries: string[];
  finalReview?: boolean;
  delay?: number;
};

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
    let delay = 1500;
    try {
      const packet: Packet = {
        parent,
        run,
        entries: [...pending.values()],
        ...(pending.has(reviewKey) && { finalReview: true })
      };
      await send(packet, notice.controller.signal, () => {
        sent = true;
        for (const [id, value] of pending)
          if (notice.items.get(id) === value) notice.items.delete(id);
      });
      delay = packet.delay ?? delay;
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
            sent ? 0 : delay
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

// Serialize short writes so clearing an input cannot overtake its insertion.
let writes = Promise.resolve();
function persist(action: (db: Db) => Promise<unknown>) {
  writes = writes
    .then(async () => {
      await action((await memory()).db);
    })
    .catch(() => console.error('uuli: wake queue write failed'));
  return writes;
}
export function enqueueNotice(
  parent: string,
  run: string,
  slot: string,
  body: string,
  delay = 1500
) {
  const id = randomUUID();
  queue.enqueueNotice(parent, run, slot, id, delay);
  return persist((db) => db.transaction((tx) => saveWake(tx, parent, run, slot, body, id)));
}
export function scheduleWake(parent: string, run: string, slot: string, id: string) {
  queue.enqueueNotice(parent, run, slot, id);
}
export async function recoverWakeups(db: Db) {
  for (const row of await recoverWakes(db)) scheduleWake(row.chat_id, row.run_id, row.slot, row.id);
}
export function clearQuestion(run: string, id: string) {
  queue.clearQuestion(run, id);
  return persist((db) =>
    db.query(
      "update wake_events set status='cancelled',body='' where run_id=$1 and slot=$2 and status='pending'",
      [run, id]
    )
  );
}
export function cancelWake(run: string, abort = false) {
  queue.cancelWake(run, abort);
  return persist((db) =>
    db.query(
      "update wake_events set status='cancelled',body='' where run_id=$1 and status in ('pending','delivering')",
      [run]
    )
  );
}
export function cancelParentWakes(chats: readonly string[]) {
  queue.cancelParentWakes(chats);
  return persist((db) =>
    db.query(
      "update wake_events set status='cancelled',body='' where chat_id=any($1::text[]) and status in ('pending','delivering')",
      [chats]
    )
  );
}
const queue = createWakeQueue(
  (parent) => waiting(parent).thinking,
  async (packet, signal, accepted) => {
    const { parent, run } = packet;
    await writes;
    const mem = await memory();
    const access = await mem.getSetting<AccessChoice>('access');
    const row = (
      await mem.db.query<Run>(
        "select * from workflow_runs where id=$1 and parent_chat_id=$2 and status not in ('completed','failed','cancelled','interrupted')",
        [run, parent]
      )
    ).rows[0];
    if (!row || !(await visibleRun(mem.db, row)) || signal.aborted) {
      if (!signal.aborted) await cancelWake(run);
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
    if (signal.aborted) return;
    const batch = await claimWakes(mem.db, run, packet.entries);
    if (!batch) {
      accepted();
      return;
    }
    if (!batch.rows) {
      packet.delay = batch.delay;
      return;
    }
    const { nonce, rows } = batch;
    if (signal.aborted) {
      await finishWakes(mem.db, nonce, 'cancelled');
      return;
    }
    packet.entries = rows.map((r) => r.body);
    if (
      packet.finalReview &&
      !(await mem.db.transaction((tx) => needsFinalReview(tx, run, parent, false)))
    ) {
      await finishWakes(mem.db, nonce, 'cancelled');
      accepted();
      return;
    }
    let sent: string | undefined;
    try {
      const result = await say(parent, 'Review team updates and coordinate the next action.', {
        team: { run, nonce },
        internalPrompt: true,
        signal,
        onAccepted(line) {
          sent = line;
          packets.set(line, packet);
        }
      });
      if (signal.aborted || result?.reply.trail?.stopped) {
        await cancelWake(run);
        accepted();
        return;
      }
      if (!sent) {
        if (await finishWakes(mem.db, nonce, waiting(parent).thinking ? 'busy' : 'retry')) return;
        await interruptIfSettled();
        return;
      }
      if (result === null || result?.reply.failed) throw new WorkflowError('provider_failed');
      await finishWakes(mem.db, nonce, 'delivered');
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
        await enqueueNotice(parent, run, reviewKey, 'All assignments have settled.');
    } catch {
      if (
        await finishWakes(
          mem.db,
          nonce,
          signal.aborted ? 'cancelled' : sent ? 'dead_letter' : 'retry'
        )
      )
        return;
      await interruptIfSettled();
    } finally {
      if (sent) packets.delete(sent);
    }
  },
  notices
);
export const { parentIdle, wakesIdle } = queue;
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
    kind:
      stage?.role === 'review' || stage?.role === 'verify' ? 'review_completed' : 'worker_settled',
    role: stage?.role,
    outcome: r?.outcome,
    findingsCount: r?.findings?.length ?? 0,
    ...workerProgress(task),
    restart: task.workspace.recovery,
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
