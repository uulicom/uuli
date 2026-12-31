import { isDeepStrictEqual } from 'node:util';
import { memory, type Tx } from '@uuli/memory';
import { profileName } from '../../permits/run-access.ts';
import { toolSignal } from '../ai/debug-log.ts';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { catalog } from '../chat-models.ts';
import { record } from '../diagnostics.ts';
import { destination } from '../live/start-chats.ts';
import { toolOutcome } from '../live/tool-outcome.ts';
import { withPausedIdle, type LiveTurn } from '../live/turn.ts';
import { workerPermissionsCurrent } from '../live/worker-grants.ts';
import { visibleRun } from './autonomy.ts';
import { ceiling } from './envelope.ts';
import { canRenewRunning, refreshInputs, renewTeamAccess } from './runner.ts';
import { event, locked, type Run } from './store-types.ts';

async function reviewable(tx: Tx, run: Run) {
  if (!['running', 'interrupted', 'paused_quota', 'needs_user'].includes(run.status)) return false;
  return canRenewRunning(tx, run.id, undefined, run.status !== 'running');
}

// A second blocked operation, turn or provider cannot ask again after a refusal.
// The person can still review access directly in Team chat.
async function requested(tx: Tx, id: string, scopeVersion: number) {
  return (
    (
      await tx.query(
        `select 1 from workflow_events where run_id=$1 and kind='access_review_requested'
     and payload->>'scopeVersion'=$2 limit 1`,
        [id, String(scopeVersion)]
      )
    ).rows.length > 0
  );
}

const renewalHint =
  'Pause delegation. The user can renew access in Team chat. Do not ask again, expand access or take over the work.';

export async function accessGap(turn: LiveTurn, run: Run) {
  const { db } = await memory();
  const scopeVersion = run.stages[0].envelope!.version;
  // A stale grant can mean a deliberate revocation or a process restart.
  // Never let an unattended turn replace it.
  const eligible =
    turn.mode !== 'auto' &&
    !turn.guest &&
    !turn.teamWorker &&
    !turn.closed &&
    !turn.signal.aborted &&
    (await reviewable(db, run)) &&
    !(await requested(db, run.id, scopeVersion));
  const result = toolOutcome(
    'blocked',
    'access_review_required',
    eligible ? ['request_access_review'] : ['wait_for_user']
  );
  if (eligible) {
    (turn.teamAccessGaps ??= new Map()).set(result.operationId, {
      runId: run.id,
      version: run.version,
      scopeVersion
    });
  }
  return {
    ...result,
    runId: run.id,
    modelHint: eligible
      ? 'Use request_access_review once with this runId and operationId. Do not retry the blocked action.'
      : renewalHint
  };
}

export async function reviewTeamAccess(turn: LiveTurn, runId: string, operationId: string) {
  const gap = turn.teamAccessGaps?.get(operationId);
  const parent = turn.chat!;
  const line = turn.list!.line!;
  if (
    turn.mode === 'auto' ||
    !gap ||
    gap.runId !== runId ||
    turn.teamWorker ||
    turn.guest ||
    (turn.teamRun && turn.teamRun !== runId)
  )
    return;
  const { version, scopeVersion } = gap;
  turn.teamAccessGaps!.delete(operationId);
  const { db } = await memory();
  const signal = toolSignal(AbortSignal.any([turn.signal, AbortSignal.timeout(5 * 60_000)]));
  // Build the proposed grant on a detached row. Rebuild it after the answer
  // under the same run lock. No worker message or tool arguments are retained.
  async function candidate(tx: Tx) {
    const run = await locked(tx, runId);
    const first = run?.stages[0];
    if (
      !run ||
      run.version !== version ||
      run.parent_chat_id !== parent ||
      first?.envelope?.version !== scopeVersion ||
      first.permissions?.parent !== parent ||
      workerPermissionsCurrent(first.permissions, parent) ||
      !(await visibleRun(tx, run)) ||
      !(await reviewable(tx, run)) ||
      !(await renewTeamAccess(tx, run)) ||
      signal.aborted ||
      turn.closed
    )
      return;
    return run;
  }
  const { profiles } = await catalog();
  const proposal = await db.transaction(async (tx) => {
    const run = await candidate(tx);
    if (!run) return;
    if (await requested(tx, runId, scopeVersion)) return;
    await event(tx, runId, 'access_review_requested', { scopeVersion, operationId });
    return run;
  });
  if (!proposal)
    return {
      ...toolOutcome('blocked', 'access_review_unavailable', ['wait_for_user']),
      runId,
      reviewedOperationId: operationId,
      decision: 'unavailable',
      resumedWorkers: [],
      modelHint: renewalHint
    };
  const first = proposal.stages[0];
  const scope = first.envelope!;
  const names = profiles.map(({ cli, id, label }) => ({ cli, profileId: id, label }));
  const call = openPermitCall({ scope: 'chat:' + parent, chat: parent, where: 'A chat' }, [], true);
  let answer: boolean | null;
  try {
    answer = await withPausedIdle(turn, () =>
      askLocal(
        call,
        {
          title: 'Renew this team’s access?',
          detail:
            'Renew only this run’s previous access. No assignment starts or retries on approval. This request expires in five minutes.',
          orchestration: {
            action: 'grant_permissions',
            runs: [
              { id: runId, title: proposal.title, workers: proposal.stages.map((s) => s.name) }
            ],
            mode: ceiling(scope),
            target: scope.project
              ? scope.project.path + ' · ' + scope.project.baseBranch
              : 'No project',
            reason:
              scope.posture === 'auto_worktree'
                ? 'Auto allows edits and sandboxed commands in isolated working copies.'
                : scope.posture === 'ask'
                  ? 'Ask before edits and commands.'
                  : 'Plan only.',
            guidance: [
              scope.approvedProviders.map((p) => profileName(p, names)).join(', '),
              scope.allowLocalPreviews ? 'Local previews allowed' : 'No local previews',
              scope.allowPackageInstalls
                ? 'Package installs allowed'
                : scope.allowDependencySetup
                  ? 'Project dependency setup only'
                  : 'No package installs',
              scope.autoForAll && 'Auto for all approved logins',
              scope.softBudget?.maxWorkers && 'Worker limit: ' + scope.softBudget.maxWorkers,
              scope.softBudget?.maxMinutes && 'Minute limit: ' + scope.softBudget.maxMinutes,
              'Up to ' + scope.maxConcurrency + ' workers at once'
            ]
              .filter(Boolean)
              .join('\n')
          }
        },
        {},
        signal
      )
    );
  } finally {
    closePermitCall(call);
  }
  const where = answer && !signal.aborted && (await destination(parent, line, turn));
  const decision = await db.transaction(async (tx) => {
    if (answer !== true) return answer === false ? 'denied' : 'expired';
    if (
      !where ||
      where.hidden ||
      where.context?.startsWith('handoff:') ||
      where.folder !== (proposal.folder_id ?? undefined) ||
      (scope.project && scope.project.path !== where.project?.path)
    )
      return 'expired';
    const current = await candidate(tx);
    if (
      !current ||
      !isDeepStrictEqual(current.stages, proposal.stages) ||
      !workerPermissionsCurrent(first.permissions!, parent)
    )
      return 'expired';
    await tx.query(
      'update workflow_runs set stages=$2,version=version+1,updated_at=now() where id=$1',
      [runId, JSON.stringify(current.stages)]
    );
    await event(tx, runId, 'access_reviewed', {
      version: scope.version,
      posture: scope.posture,
      operationId
    });
    if (signal.aborted || turn.closed || !workerPermissionsCurrent(first.permissions!, parent))
      throw new DOMException('Review expired', 'AbortError');
    return 'approved';
  });
  record('chat.workerReview', {
    outcome: decision === 'approved' ? 'answered' : decision === 'denied' ? 'cancelled' : 'expired'
  });
  if (decision === 'approved') await refreshInputs(db, runId);
  return {
    ...toolOutcome(
      decision === 'approved' ? 'completed' : 'blocked',
      'access_review_' + decision,
      decision === 'approved' ? ['check_workers'] : ['wait_for_user']
    ),
    runId,
    reviewedOperationId: operationId,
    decision,
    ...(decision === 'approved' && { scopeVersion: scope.version }),
    resumedWorkers: [],
    modelHint:
      decision === 'approved'
        ? 'No operation was replayed. Check workers and decide the next action within the reviewed scope.'
        : decision === 'denied'
          ? 'Access stays off unless the user changes it in Team chat. Do not ask again or escalate.'
          : renewalHint
  };
}
