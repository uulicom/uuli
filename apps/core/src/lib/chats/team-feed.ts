import type { AgentDefinition } from '@uuli/contract';
import { AI_NAME } from './progress.ts';
import { attemptLink } from './sidebar-runs.ts';
import {
  statusLabel,
  workerFace,
  type Details,
  type Ticket,
  type TeamPost
} from './workflow-activity.ts';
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
      name: spec ? AI_NAME[spec.provider] : agent.name,
      spec,
      count,
      state,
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

type Mention = Pick<TeamRow, 'name' | 'number' | 'href' | 'title'>;

// Directed messages know their recipient. Free text must identify a unique
// teammate or a specific step. A shared name alone never opens a guessed chat.
export function teamMentions(rows: Mention[]) {
  const names = new Map<string, Mention[]>();
  for (const row of rows) {
    const name = row.name.trim().toLowerCase();
    if (!name) continue;
    const group = names.get(name) ?? [];
    group.push(row);
    names.set(name, group);
  }
  const keys = [...names.keys()].sort((a, b) => b.length - a.length);
  function link(row: Mention) {
    const repeated = (names.get(row.name.trim().toLowerCase())?.length ?? 0) > 1;
    return {
      text: '@' + row.name + (repeated ? ' (' + row.number + ')' : ''),
      href: row.href,
      title: row.number + ' · ' + row.title
    };
  }
  return (text: string, to?: Mention, address = true) => {
    const parts: { text: string; href?: string; title?: string }[] = [];
    let start = 0;
    for (const match of text.matchAll(/(?<![\p{L}\p{N}_@])@/gu)) {
      const i = match.index;
      if (i < start) continue;
      const tail = text.slice(i + 1, i + 1 + (keys[0]?.length ?? 0) + 1).toLowerCase();
      const key = keys.find(
        (k) => tail.startsWith(k) && !/^[\p{L}\p{M}\p{N}_-]/u.test(tail.slice(k.length))
      );
      if (!key) continue;
      const group = names.get(key)!;
      const end = i + key.length + 1;
      const step = /^\s*\((\d+[a-z]*)\)/i.exec(text.slice(end));
      const row = step
        ? group.find((r) => r.number === step[1].toLowerCase())
        : group.length === 1
          ? group[0]
          : to && group.includes(to)
            ? to
            : undefined;
      if (!row) continue;
      if (start < i) parts.push({ text: text.slice(start, i) });
      parts.push(link(row));
      start = end + (step?.[0].length ?? 0);
    }
    if (start < text.length) parts.push({ text: text.slice(start) });
    if (address && to && parts[0]?.title !== link(to).title) parts.unshift(link(to), { text: ' ' });
    return parts;
  };
}

type Step = Details['steps'][number] & { taskId: string };
type Entry = { id: string; at?: string } & (
  | { kind: 'change'; change: NonNullable<Details['changes']>[number] }
  | { kind: 'post'; post: TeamPost }
  | { kind: 'step'; step: Step }
  | { kind: 'note'; from: string; to?: string; text: string }
);

// Handoffs appear when the result arrives, even when siblings finish out of order.
export function teamFeed(
  details: Pick<Details, 'changes' | 'events' | 'teamPosts'>,
  steps: Step[]
) {
  const entries: Entry[] = [];
  for (const post of details.teamPosts ?? []) {
    entries.push({ kind: 'post', id: 'post-' + post.id, at: post.at, post });
  }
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
