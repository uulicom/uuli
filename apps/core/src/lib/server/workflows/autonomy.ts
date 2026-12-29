import { error } from '@sveltejs/kit';
import { memory, type Tx } from '@uuli/memory';
import { z } from 'zod';
import { defaultPolicy, levels, type Autonomy, type PlanChange } from '../../chats/autonomy.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { record } from '../diagnostics.ts';
import { event, locked, orphanedReceipt, type Run } from './store-types.ts';
import { policySchema } from './policy.ts';

export async function planState(tx: Tx, id: string) {
  const { rows } = await tx.query<{
    id: string;
    at: string;
    kind: string;
    payload: Omit<PlanChange, 'at' | 'id'>;
  }>(
    "select id,created_at as at,kind,payload from workflow_events where run_id=$1 and kind in ('autonomy','plan_change') order by created_at,id",
    [id]
  );
  const policy = policySchema.safeParse(rows.findLast((r) => r.kind === 'autonomy')?.payload);
  const changes = rows
    .filter((r) => r.kind === 'plan_change')
    .map((r) => ({ ...r.payload, id: r.id, at: r.at }));
  return { autonomy: policy.success ? policy.data : defaultPolicy(), changes };
}

export async function visibleRun(tx: Tx, run: Pick<Run, 'parent_chat_id' | 'folder_id' | 'id'>) {
  const { rows } = await tx.query<TitledChat & { valid: boolean }>(
    `
    select id,title,created_at,title_private, (archived_at is null and folder_id is not distinct from $2
    and ((id=$1 and coalesce(context,'') not like 'handoff:%') or context='handoff:'||$1)) as valid from chats where (id=$1
    or id in (select child_chat_id from workflow_tasks where run_id=$3))
    and not exists (select 1 from workflow_tasks t where run_id=$3 and ${orphanedReceipt})`,
    [run.parent_chat_id, run.folder_id, run.id]
  );
  return (
    rows.some((r) => r.id === run.parent_chat_id) &&
    rows.every((r) => r.valid) &&
    !(await markedPrivate(rows, tx)).size
  );
}
export async function withinBudget(tx: Tx, run: Run, policy: Autonomy, changes: PlanChange[]) {
  if (
    policy.level === 'follow' ||
    changes.filter((c) => c.automatic && c.outcome === 'applied').length >= policy.changes
  )
    return false;
  const { rows } = await tx.query<{ ok: boolean }>(
    `select (now()-created_at < $2 * interval '1 minute' and
    (select coalesce(sum(tokens),0) from egress where run_id=$1)<$3) as ok from workflow_runs where id=$1`,
    [run.id, policy.minutes, policy.tokens]
  );
  return !!rows[0]?.ok;
}

export async function changePolicy(input: unknown) {
  const parsed = z
    .strictObject({
      action: z.literal('autonomy'),
      runId: z.string().min(1).max(160),
      version: z.number().int(),
      autonomy: policySchema
    })
    .safeParse(input);
  if (!parsed.success) error(400);
  const { runId, version, autonomy } = parsed.data;
  const mem = await memory();
  try {
    await mem.db.transaction(async (tx) => {
      const run = await locked(tx, runId);
      if (
        !run ||
        run.version !== version ||
        !run.stages[0]?.workers ||
        ![
          'running',
          'needs_user',
          'waiting_gate',
          'waiting_alignment',
          'paused_quota',
          'interrupted'
        ].includes(run.status) ||
        !(await visibleRun(tx, run))
      )
        error(409);
      await event(tx, runId, 'autonomy', autonomy);
      await event(tx, runId, 'plan_change', {
        who: 'You',
        summary: levels[autonomy.level].name,
        reason:
          autonomy.level === 'follow'
            ? levels.follow.text
            : 'Ask before the next plan change after ' +
              autonomy.changes +
              (autonomy.changes === 1 ? ' automatic change, ' : ' automatic changes, ') +
              autonomy.minutes +
              ' minutes or ' +
              autonomy.tokens.toLocaleString() +
              ' tokens, including cached tokens. Approved work continues.',
        outcome: 'policy'
      });
      await tx.query('update workflow_runs set version=version+1,updated_at=now() where id=$1', [
        runId
      ]);
    });
    record('team.adaptive', { outcome: 'policy' });
    return { ok: true };
  } catch (e) {
    record('team.adaptive', { outcome: 'refused' });
    throw e;
  }
}
