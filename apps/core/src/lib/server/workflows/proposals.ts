import { randomUUID } from 'node:crypto';
import { memory, type Tx } from '@uuli/memory';
import { handoffCard, showHandoff, removeHandoff } from '../ai/permits.ts';
import { permitAudit } from '../approval-history.ts';
import { record } from '../diagnostics.ts';
import type { Proposal } from '../live/start-chats.ts';
import { reviewSelection } from './chain-schema.ts';

export const waiting =
  'Handoff proposal saved and waiting for the user to click Launch. Stop here and wait. Do not claim runs started or completed, or extrapolate results.';

export async function saveProposal(source: string, proposal: Proposal) {
  const id = 'handoff-' + randomUUID();
  const { db } = await memory();
  const { rows } = await db.query<{ created_at: Date }>(
    "insert into workflow_proposals(id,source,status,proposal) values($1,$2,'waiting',$3) returning created_at",
    [id, source, JSON.stringify(proposal)]
  );
  showHandoff(id, proposal.parent, proposal.batch, rows[0].created_at.getTime());
  record('chat.handoff', { outcome: 'waiting' });
  return id;
}

// Boot never replays a turn or starts work. The stream restores only a review card.
export async function restoreHandoffs() {
  const { db } = await memory();
  const { rows } = await db.query<{
    id: string;
    chat: string;
    batch: Proposal['batch'];
    created_at: Date;
  }>(
    `select p.id, p.created_at, m.chat_id as chat, p.proposal->'batch' as batch
    from workflow_proposals p join chat_messages m on m.id=p.source
    join chats c on c.id=m.chat_id where p.status='waiting' and c.archived_at is null order by p.created_at`
  );
  for (const row of rows) showHandoff(row.id, row.chat, row.batch, row.created_at.getTime());
}

const statusNotes: Record<string, string> = {
  waiting: 'A handoff is waiting for Launch. It has no results.',
  declined: 'The user declined a handoff. No workers started for it.',
  launching: 'Launch was requested. Check worker status before reporting results.',
  partial: 'Only some requested workers started. Check worker status before reporting results.',
  interrupted: 'Launch was interrupted. Check Activity before proposing another handoff.',
  failed: 'A handoff could not start.'
};

export async function proposalNotes(db: Tx, parent: string) {
  const { rows } = await db.query<{ status: string }>(
    `select p.status from workflow_proposals p
    join chat_messages m on m.id=p.source where m.chat_id=$1
    order by p.created_at desc limit 10`,
    [parent]
  );
  return rows.flatMap(({ status }) =>
    Object.hasOwn(statusNotes, status) ? [statusNotes[status]] : []
  );
}

export async function proposalReceipt(id: string) {
  const { rows } = await (
    await memory()
  ).db.query<{ status: string }>('select status from workflow_proposals where id=$1', [id]);
  switch (rows[0]?.status) {
    case 'waiting':
      return 'I saved the handoff for review. Click Launch to start the selected workers or Dismiss to cancel.';
    case 'declined':
      return 'You cancelled the handoff. No workers started.';
    case 'interrupted':
      return 'The launch was interrupted. Check Activity before trying again.';
    case 'partial':
      return 'Only some workers started. Check Activity before trying again.';
    case 'failed':
      return 'The handoff could not start. Check the project and AI settings.';
    case 'started':
    case 'launching':
      return 'You approved the handoff. Check Activity for progress and results.';
    default:
      return 'This handoff is no longer available.';
  }
}

export async function answerHandoff(id: string, code: string, allow: boolean, selection?: unknown) {
  const view = handoffCard(id, code);
  if (!view?.chats || (!allow && selection !== undefined)) return false;
  const choice = allow ? reviewSelection(view.chats, selection) : undefined;
  if (allow && !choice) return false;
  const { db } = await memory();
  let launch: (() => Promise<'started' | 'failed' | 'partial'>) | undefined;
  if (choice) {
    const { rows } = await db.query<{ proposal: Proposal; source: string }>(
      "select proposal,source from workflow_proposals where id=$1 and status='waiting'",
      [id]
    );
    if (!rows.length) return false;
    const { prepareLaunch } = await import('../live/start-chats.ts');
    launch = await prepareLaunch(rows[0].source, rows[0].proposal, choice).catch(() => undefined);
    if (!launch) return 'stale';
  }
  // Claim exactly once, even if two windows approved the same review concurrently.
  const claim = await db.query<{ source: string }>(
    "update workflow_proposals set status=$2,proposal=null where id=$1 and status='waiting' returning source",
    [id, allow ? 'launching' : 'declined']
  );
  if (!claim.rows.length) return false;
  removeHandoff(id);
  await permitAudit({ ...view, chats: { ...view.chats, choice } })(allow ? 'allowed' : 'declined');
  const outcome = launch ? await launch().catch(() => 'failed' as const) : 'declined';
  if (allow) await db.query('update workflow_proposals set status=$2 where id=$1', [id, outcome]);
  record('chat.handoff', { outcome });
  if (view.chat) {
    const { keepCardAction } = await import('../chat-actions.ts');
    const message = {
      declined: 'You dismissed the handoff. No workers started.',
      started: 'You launched the selected workers.',
      partial: 'Only some selected workers started. Check Activity.',
      failed: 'The selected workers could not start. Check the project and AI settings.'
    }[outcome];
    await keepCardAction(view.chat, claim.rows[0].source, id, message).catch(() => false);
  }
  return outcome;
}
