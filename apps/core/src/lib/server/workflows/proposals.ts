import { clearOffers } from '../live/session.ts';
import { error } from '@sveltejs/kit';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { memory, type Tx } from '@uuli/memory';
import { available } from '@uuli/platform';
import { handoffCard, showHandoff, removeHandoff } from '../ai/permits.ts';
import { permitAudit } from '../approval-history.ts';
import { record } from '../diagnostics.ts';
import type { Proposal } from '../live/start-chats.ts';
import { projectBaseBranch } from '../../chats/projects.ts';
import { reviewEnvelope, type RunEnvelope } from './envelope.ts';
import { reviewSelection } from './chain-schema.ts';

export const waiting =
  'Handoff saved for review. No new work has started. Do not sleep, poll, ask for separate approval or claim results. End this turn after proposing any remaining assignments.';

// Only the originating parent turn can extend a draft. Persist every assignment
// for crash recovery, but issue no review code until the last write settles and
// the turn closes. Reconnecting permit streams must respect the same boundary.
type Draft = { owner: AbortSignal; writing: boolean; publish?: () => void };
const drafts = new Map<string, Draft>();

export async function cancelProposal(id: string) {
  if (!drafts.delete(id)) return;
  const { db } = await memory();
  await db.query(
    "update workflow_proposals set status='declined',proposal=null where id=$1 and status in ('draft','waiting')",
    [id]
  );
}

export async function commitProposal(id: string) {
  const draft = drafts.get(id);
  if (!draft) return;
  if (draft.writing || draft.owner.aborted) return cancelProposal(id);
  const { db } = await memory();
  const result = await db.query(
    "update workflow_proposals set status='waiting' where id=$1 and status='draft' returning id",
    [id]
  );
  if (!drafts.delete(id) || !result.rows.length) return;
  draft.publish?.();
}

export async function saveProposal(source: string, proposal: Proposal, owner?: AbortSignal) {
  const id = 'handoff-' + randomUUID();
  const { db } = await memory();
  const draft: Draft | undefined = owner && { owner, writing: true };
  if (draft) drafts.set(id, draft);
  try {
    const { rows } = await db.query<{ created_at: Date }>(
      'insert into workflow_proposals(id,source,status,proposal) values($1,$2,$4,$3) returning created_at',
      [id, source, JSON.stringify(proposal), draft ? 'draft' : 'waiting']
    );
    const created = rows[0].created_at.getTime();
    const publish = () => showHandoff(id, proposal.parent, proposal.batch, created);
    if (draft) {
      draft.publish = publish;
      draft.owner.addEventListener(
        'abort',
        () => {
          void cancelProposal(id).catch(() => {});
        },
        { once: true }
      );
    } else publish();
    record('chat.handoff', { outcome: 'waiting' });
    return id;
  } finally {
    if (draft) {
      draft.writing = false;
      if (!draft.publish) drafts.delete(id);
      else if (draft.owner.aborted) await cancelProposal(id);
    }
  }
}

export async function appendProposal(
  saved: { id: string; proposal: Proposal; created_at: Date },
  proposal: Proposal,
  owner: AbortSignal
) {
  const { db } = await memory();
  const draft = drafts.get(saved.id);
  if (!draft || draft.owner !== owner || owner.aborted || draft.writing) return false;
  draft.writing = true;
  try {
    const updated = await db.query(
      "update workflow_proposals set proposal=$2 where id=$1 and status='draft' and proposal=$3::jsonb returning id",
      [saved.id, JSON.stringify(proposal), JSON.stringify(saved.proposal)]
    );
    if (!updated.rows.length) return false;
    draft.publish = () =>
      showHandoff(saved.id, proposal.parent, proposal.batch, saved.created_at.getTime());
    return true;
  } finally {
    draft.writing = false;
  }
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
  for (const row of rows) {
    if (!drafts.has(row.id)) showHandoff(row.id, row.chat, row.batch, row.created_at.getTime());
  }
}

const statusNotes: Record<string, string> = {
  waiting: 'A handoff is waiting for the user to start it. It has no results.',
  declined: 'The user declined a handoff. No workers started for it.',
  launching: 'Launch was requested. Check worker status before reporting results.',
  partial: 'Only some requested workers started. Check worker status before reporting results.',
  interrupted: 'Launch was interrupted. Check Activity before proposing another handoff.',
  failed: 'A handoff could not start.'
};

export async function proposalNotes(db: Tx, parent: string) {
  const { rows } = await db.query<{ status: string; existing: string | null }>(
    `select p.status,r.id as existing from workflow_proposals p
    left join workflow_runs r on r.id=p.proposal->>'runId' and r.parent_chat_id=$1
    join chat_messages m on m.id=p.source where m.chat_id=$1
    order by p.created_at desc limit 10`,
    [parent]
  );
  return rows.flatMap(({ status, existing }) =>
    status === 'interrupted' && existing
      ? ['Launch interrupted. Check existing run ' + existing + ' before proposing more work.']
      : Object.hasOwn(statusNotes, status)
        ? [statusNotes[status]]
        : []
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
        return 'I saved the steps. Review the project and start the team when you’re ready.';
      return 'I saved the handoff for review. Start the selected work on the card or dismiss it.';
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

// Keep a second window or phone from changing this card while the first is preparing a copy.
// Only the conditional database claim below can actually start workers.
const preparing = new Set<string>();
export async function answerHandoff(
  id: string,
  code: string,
  allow: boolean,
  selection?: unknown,
  project?: unknown
) {
  if (preparing.has(id)) return false;
  preparing.add(id);
  try {
    if (project === undefined) return await claimLaunch(id, code, allow, selection);
    const view = handoffCard(id, code);
    if (!allow || !view?.chat || (!view.chats?.needsProject && !view.chats?.offerProject))
      return false;
    const choice = reviewSelection(view.chats, selection);
    if (!choice?.envelope?.project) return false;
    const selected = choice.envelope;
    const chat = view.chat;
    const batch = await prepare(id, code, chat, async (proposal) => {
      // Avoid creating even an empty project when the card has expired, a provider
      // is unavailable or a forged selection asks for more than the user saw.
      const { envelope, providers } = proposal.batch;
      if (!envelope || envelope.project || !providers || !proposal.additions || !proposal.runId)
        error(409, 'Review this team again.');
      const { availableAgents } = await import('../live/start-chats.ts');
      const { profiles } = await availableAgents(proposal.where.folder);
      const connected = providers.filter((p) =>
        profiles.some((q) => q.id === p.profileId && p.cli === q.cli && !q.limited && !q.textLimit)
      );
      let scope: RunEnvelope;
      try {
        scope = reviewEnvelope(
          selected,
          { ...envelope, project: selected.project },
          connected,
          false
        );
      } catch {
        error(409, 'Check the team’s access and connected profiles.');
      }
      const { reviewedTargets } = await import('./tools.ts');
      if (
        !scope.project ||
        !reviewedTargets(
          proposal.batch,
          choice,
          profiles,
          structuredClone(proposal.additions),
          scope
        ) ||
        (scope.softBudget?.maxWorkers && scope.softBudget.maxWorkers < proposal.additions.length) ||
        handoffCard(id, code) !== view
      )
        error(409, 'Review the team and its limits again.');
      const { resolveLaunchProject } = await import('../projects.ts');
      return resolveLaunchProject(chat, project, scope.project);
    });
    try {
      return await claimLaunch(id, code, true, selection, batch);
    } finally {
      // The project is linked. If launch revalidation failed, only show the updated review
      // with a fresh code. Never emit another card during a successful launch.
      if (handoffCard(id, code) === view) {
        removeHandoff(id);
        showHandoff(id, chat, batch, view.created);
      }
    }
  } finally {
    preparing.delete(id);
  }
}

async function claimLaunch(
  id: string,
  code: string,
  allow: boolean,
  selection?: unknown,
  prepared?: Proposal['batch']
) {
  const view = handoffCard(id, code);
  if (!view?.chats || (!allow && selection !== undefined)) return false;
  const batch = prepared ?? view.chats;
  if (allow && batch.needsProject) return false;
  const choice = allow ? reviewSelection(batch, selection) : undefined;
  if (allow && !choice) return false;
  const { db } = await memory();
  let reviewed: string | null = null;
  let launch: (() => Promise<'started' | 'failed' | 'partial'>) | undefined;
  if (choice) {
    const { rows } = await db.query<{ proposal: Proposal; source: string }>(
      "select proposal,source from workflow_proposals where id=$1 and status='waiting'",
      [id]
    );
    if (
      !rows.length ||
      !isDeepStrictEqual(JSON.parse(JSON.stringify(batch)), rows[0].proposal.batch)
    )
      return false;
    const { prepareLaunch } = await import('../live/start-chats.ts');
    reviewed = JSON.stringify(rows[0].proposal);
    launch = await prepareLaunch(rows[0].source, rows[0].proposal, choice).catch(() => undefined);
    if (!launch) return 'stale';
  }
  if (handoffCard(id, code) !== view) return false;
  // Claim exactly once, even if two windows approved the same review concurrently.
  const claim = await db.query<{ source: string }>(
    "update workflow_proposals set status=$2,proposal=null where id=$1 and status='waiting' and ($3::jsonb is null or proposal=$3::jsonb) returning source",
    [id, allow ? 'launching' : 'declined', reviewed]
  );
  if (!claim.rows.length) return false;
  removeHandoff(id);
  await permitAudit({ ...view, chats: { ...batch, choice } })(allow ? 'allowed' : 'declined');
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

type AttachProject = (tx: Tx) => Promise<{ changed: boolean; resetMode: boolean }>;

// Replace the waiting card with a fresh approval code. The project choice never launches work.
export async function prepareProject(
  id: string,
  code: string,
  parent: string,
  path: string,
  attach: AttachProject
) {
  const view = handoffCard(id, code);
  if (preparing.has(id) || !view?.chats?.needsProject) error(409, 'Reopen the pending handoff.');
  preparing.add(id);
  try {
    const batch = await prepare(id, code, parent, async () => ({ path, attach }));
    removeHandoff(id);
    showHandoff(id, parent, batch, view.created);
  } finally {
    preparing.delete(id);
  }
}

async function prepare(
  id: string,
  code: string,
  parent: string,
  resolve: (proposal: Proposal) => Promise<{
    path: string;
    base?: string;
    attach: AttachProject;
  }>
) {
  if (!available('team-git'))
    error(409, 'This computer supports Plan teams without project changes.');
  const view = handoffCard(id, code);
  if ((!view?.chats?.needsProject && !view?.chats?.offerProject) || view.chat !== parent)
    error(409, 'Reopen the pending handoff.');
  const { db } = await memory();
  const { rows } = await db.query<{ source: string; proposal: Proposal }>(
    "select source,proposal from workflow_proposals where id=$1 and status='waiting'",
    [id]
  );
  const row = rows[0];
  if (
    !row ||
    (!row.proposal.batch.needsProject && !row.proposal.batch.offerProject) ||
    row.proposal.parent !== parent ||
    !isDeepStrictEqual(JSON.parse(JSON.stringify(view.chats)), row.proposal.batch)
  )
    error(409, 'The handoff has changed.');
  const { destination } = await import('../live/start-chats.ts');
  const current = await destination(parent, row.source);
  if (!current || !isDeepStrictEqual(JSON.parse(JSON.stringify(current)), row.proposal.where))
    error(409, 'The chat changed. Ask for a fresh handoff.');
  if (
    current.hidden ||
    current.developer ||
    current.project ||
    !row.proposal.batch.envelope ||
    handoffCard(id, code) !== view
  )
    error(409, 'Review this handoff again.');
  const { path, base, attach } = await resolve(row.proposal);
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
  if (base && where.base !== base)
    error(409, 'The starting branch changed. Choose the project again to review it.');
  const after = await destination(parent, row.source);
  if (
    !after ||
    !isDeepStrictEqual(JSON.parse(JSON.stringify(after)), row.proposal.where) ||
    handoffCard(id, code) !== view
  )
    error(409, 'The chat changed. Ask for a fresh handoff.');
  const batch = {
    ...row.proposal.batch,
    requiresCopy: true,
    needsProject: undefined,
    offerProject: undefined,
    sourceLine: undefined,
    resetMode: undefined,
    project: path,
    envelope: {
      ...row.proposal.batch.envelope,
      posture: 'ask' as const,
      project: { path, baseBranch: projectBaseBranch(where.base) }
    },
    developer: undefined,
    base: { main: 'local origin/main', local: 'local main', head: 'the current commit' }[where.base]
  };
  const { changed, resetMode } = await db.transaction(async (tx) => {
    const claim = await tx.query(
      "update workflow_proposals set proposal=$2 where id=$1 and status='waiting' and proposal=$3::jsonb returning id",
      [id, JSON.stringify({ ...row.proposal, where, batch }), JSON.stringify(row.proposal)]
    );
    if (!claim.rows.length) error(409, 'The handoff has already changed.');
    return attach(tx);
  });
  clearOffers(parent);
  if (changed) await (await import('../coordination.ts')).invalidateCoordination([parent]);
  if (resetMode) {
    const { logApproval } = await import('../approval-history.ts');
    await logApproval(parent, 'chat-mode', 'revoked', 'chat');
  }
  return batch;
}
