import type { AgentDefinition } from '@uuli/contract';
import { attemptLink } from './sidebar-runs.ts';
import { statusLabel, workerFace, type Details, type Ticket } from './workflow-activity.ts';
import { stepNumber } from './workflow-paths.ts';

export function teamRows(
  details: Details,
  ticket: Ticket,
  pending: ReadonlySet<string>,
  roster: AgentDefinition[]
) {
  const attempts = details.steps.flatMap((s) => (s.task ? [{ ...s, taskId: s.task }] : []));
  return details.stages.map((stage, i) => {
    const history = attempts.filter((s) => s.stage === stage.id);
    const latest = history.filter((s) => s.attempt === history.at(-1)?.attempt);
    const step =
      latest.find((s) => s.child && pending.has(s.child)) ??
      latest.find((s) => s.status !== 'completed') ??
      latest[0];
    const spec = stage.standIn ? undefined : (step?.spec ?? stage.spec);
    const agent =
      stage.standIn ??
      workerFace(roster, step?.agent ?? stage.agentId ?? stage.agentIds?.[0], step?.specialist);
    const current = i === ticket.idx;
    let state = step?.status ?? ticket.pathStates?.[i];
    if (step?.child && pending.has(step.child)) state = 'waiting_user';
    else if (current && ticket.runstate !== 'running') state = ticket.runstate;
    else if (!state)
      state = ['completed', 'failed', 'cancelled'].includes(ticket.runstate)
        ? 'skipped'
        : 'upcoming';
    const done = state === 'completed';
    const stopped = state === 'failed' || state === 'cancelled';
    const live = state === 'running' || state === 'aligning';
    const needs = [
      'waiting_user',
      'waiting_alignment',
      'waiting_gate',
      'needs_user',
      'interrupted'
    ].includes(state);
    const tone = done
      ? 'text-status-success-label'
      : needs
        ? 'text-status-caution-label'
        : stopped
          ? 'text-status-danger-label'
          : live
            ? 'text-accent-label'
            : 'text-content-secondary';
    const count = latest.length || stage.agentIds?.length || 1;
    return {
      stage,
      step,
      id: stage.id,
      dependsOn: stage.dependsOn,
      title: stage.item?.title ?? stage.name,
      number: stepNumber(details.stages, i),
      agent,
      spec,
      count,
      done,
      live,
      needs,
      tone,
      status:
        state === 'upcoming' ? 'Upcoming' : state === 'skipped' ? 'Skipped' : statusLabel(state),
      href: step ? attemptLink(step, attempts) : undefined
    };
  });
}
export type TeamRow = ReturnType<typeof teamRows>[number];

type Step = Details['steps'][number] & { taskId: string };
type Entry = { id: string; at?: string } & (
  | { kind: 'change'; change: NonNullable<Details['changes']>[number] }
  | { kind: 'step'; step: Step }
  | { kind: 'note'; from: string; to?: string; text: string }
);

// Handoffs appear when the result arrives, even when siblings finish out of order.
export function teamFeed(details: Pick<Details, 'changes' | 'events'>, steps: Step[]) {
  const entries: Entry[] = [];
  for (const step of steps) {
    if (step.status === 'queued' && !step.summary) continue;
    entries.push({
      kind: 'step',
      id: 'task-' + step.taskId,
      at: step.finished || step.started,
      step
    });
  }
  for (const [i, e] of details.events.entries()) {
    if (e.kind !== 'team_message' && e.kind !== 'team_update') continue;
    const { from, to } = e.payload;
    const text = e.kind === 'team_update' ? e.payload.message : e.payload.text;
    if (from && text)
      entries.push({
        kind: 'note',
        id: 'event-' + (e.id ?? i),
        at: e.at,
        from,
        to,
        text
      });
  }
  for (const change of details.changes ?? []) {
    if (change.outcome === 'applied')
      entries.push({ kind: 'change', id: 'change-' + change.id, at: change.at, change });
  }
  const when = (e: Entry) => (e.at ? Date.parse(e.at) : 0);
  return entries.sort((a, b) => when(a) - when(b));
}

// Keep the first paragraph in the conversation. Preserve the complete text on demand.
export function splitUpdate(text: string) {
  const body = text.trim();
  const first = body.split(/\n\s*\n/, 1)[0];
  if (body.length <= 260 && body.split('\n').length <= 4) return { preview: body, more: false };
  const chars = Array.from(first);
  const preview = chars.slice(0, 260).join('').split('\n').slice(0, 4).join('\n');
  if (preview === first) return { preview, more: first !== body };
  const cut = preview.lastIndexOf(' ');
  return { preview: (cut > 150 ? preview.slice(0, cut) : preview) + '…', more: true };
}
