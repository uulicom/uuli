import { error } from '@sveltejs/kit';
import { isDeepStrictEqual } from 'node:util';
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
  ).db.query<{ status: string; needs_project: string | null }>(
    "select status,proposal->'batch'->>'needsProject' as needs_project from workflow_proposals where id=$1",
    [id]
  );
  switch (rows[0]?.status) {
    case 'waiting':
      if (rows[0].needs_project === 'true')
        return 'I saved the steps. Choose or create a project, then review the handoff and click Launch.';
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

// Replace the waiting card with a fresh approval code. The project choice never launches work.
export async function prepareProject(
  id: string,
  code: string,
  parent: string,
  path: string,
  attach: (tx: Tx) => Promise<void>
) {
  const view = handoffCard(id, code);
  if (!view?.chats?.needsProject || view.chat !== parent) error(409, 'Reopen the pending handoff.');
  const { db } = await memory();
  const { rows } = await db.query<{ source: string; proposal: Proposal }>(
    "select source,proposal from workflow_proposals where id=$1 and status='waiting'",
    [id]
  );
  const row = rows[0];
  if (!row?.proposal.batch.needsProject || row.proposal.parent !== parent)
    error(409, 'The handoff has changed.');
  const { destination } = await import('../live/start-chats.ts');
  const current = await destination(parent, row.source);
  if (!current || !isDeepStrictEqual(JSON.parse(JSON.stringify(current)), row.proposal.where))
    error(409, 'The chat changed. Ask for a fresh handoff.');
  const where = await destination(parent, row.source, undefined, path);
  if (
    !where ||
    where.hidden ||
    where.project?.shown !== path ||
    where.project.kind !== 'code' ||
    !where.base ||
    where.developer
  )
    error(409, 'Choose a Git project with file access and isolated worktrees enabled.');
  const batch = {
    ...row.proposal.batch,
    needsProject: undefined,
    project: path,
    developer: undefined,
    base: { main: 'local origin/main', local: 'local main', head: 'the current commit' }[where.base]
  };
  await db.transaction(async (tx) => {
    const claim = await tx.query(
      "update workflow_proposals set proposal=$2 where id=$1 and status='waiting' and proposal->'batch'->>'needsProject'='true' returning id",
      [id, JSON.stringify({ ...row.proposal, where, batch })]
    );
    if (!claim.rows.length) error(409, 'The handoff has already changed.');
    await attach(tx);
  });
  removeHandoff(id);
  showHandoff(id, parent, batch, view.created);
}
