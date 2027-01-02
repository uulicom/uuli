import type { AgentDefinition } from '@uuli/contract';
import { agentRole, roleLabel } from './team.ts';
import { AI_NAME } from './progress.ts';
import { teamUsage } from './token-mix.ts';
import { attemptLink } from './sidebar-runs.ts';
import {
  statusLabel,
  workerFace,
  type Details,
  type Ticket,
  type TeamPost
} from './workflow-activity.ts';
import { displaySteps, stepNumber } from './workflow-paths.ts';

// A docked conversation can unmount while the parent uses another tool.
// Its in-memory draft and retry token belong to this chat page and run only.
export const teamViewKey = Symbol('team-view');
export const teamDraftsKey = Symbol('team-drafts');
export type TeamDraft = {
  passages?: import('./passages.ts').ChatPassage[];
  text: string;
  sending: boolean;
  failure: string;
  attempt?: { text: string; nonce: string };
  accepted?: string;
  expandedPosts?: string[];
};

export function teamRows(
  details: Details,
  ticket: Ticket,
  pending: ReadonlySet<string>,
  roster: AgentDefinition[],
  now = Date.now()
) {
  const attempts = details.steps.flatMap((s) => (s.task ? [{ ...s, taskId: s.task }] : []));
  const display = displaySteps(
    details.stages,
    !!details.stages[0]?.envelope,
    details.stages.map((stage) => attempts.find((s) => s.stage === stage.id))
  );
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
    const person = roster.find((p) => p.id === agent.id);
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
      dependsOn: display[i].dependsOn,
      observedLevel: display[i].observedLevel,
      title: stage.item?.title ?? stage.name,
      number: stepNumber(display, i),
      agent,
      role: person?.role,
      responsibility:
        stage.standIn?.specialty ??
        (person?.role === 'custom' ? roleLabel(person) : agentRole(person?.role ?? stage.role)),
      modelSpec: step?.modelSpec ?? spec ?? stage.modelSpec,
      name: spec ? AI_NAME[spec.provider] : agent.name,
      spec,
      usage: history.some((s) => s.status !== 'queued') ? teamUsage(history, now) : undefined,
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

// Keep the real step numbers so a task has the same label in the map and chat.
export function progressGroup(row: TeamRow) {
  if (row.needs) return 'Needs you';
  if (row.status === 'Paused') return 'Stopped';
  if (row.live) return 'Working';
  if (row.done) return 'Completed';
  if (['failed', 'cancelled', 'skipped'].includes(row.state)) return 'Stopped';
  return 'Up next';
}

export function progressGroups(rows: TeamRow[]) {
  const order = ['Needs you', 'Working', 'Stopped', 'Up next', 'Completed'];
  return order
    .map((label) => rows.filter((row) => progressGroup(row) === label))
    .filter((group) => group.length);
}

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
export type Entry = { id: string; at?: string } & (
  | { kind: 'change'; change: NonNullable<Details['changes']>[number] }
  | { kind: 'post'; post: TeamPost }
  | { kind: 'action'; step?: Step; text: string }
  | { kind: 'update'; step: Step; text: string }
  | { kind: 'step'; step: Step; live: boolean }
  | { kind: 'note'; from: string; to?: string; text: string }
);

// A worker can have several passes. Include messages addressed to this step
// and keep parent approvals outside this filter so they are always actionable.
export function stepPosts(entries: Entry[], stage?: string) {
  if (!stage) return entries;
  return entries.filter((entry) => {
    if (entry.kind === 'note') return entry.from === stage || entry.to === stage;
    return 'step' in entry && entry.step?.stage === stage;
  });
}

// Handoffs appear when the result arrives, even when siblings finish out of order.
export function teamFeed(
  details: Pick<Details, 'changes' | 'events' | 'teamPosts' | 'parentActivity' | 'teamHistory'>,
  steps: Step[]
) {
  const entries: Entry[] = [];
  // A saved copy can arrive while the live turn is winding down.
  const posts = new Map<string, TeamPost>();
  for (const post of [...(details.parentActivity?.updates ?? []), ...(details.teamPosts ?? [])])
    posts.set(post.id, post);
  for (const post of posts.values()) {
    entries.push({ kind: 'post', id: 'post-' + post.id, at: post.at, post });
  }
  for (const step of steps) {
    if (step.status === 'queued' && !step.summary) continue;
    entries.push({
      kind: 'step',
      live: !step.summary && (step.status === 'running' || step.status === 'aligning'),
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
  const tasks = new Map(steps.map((s) => [s.taskId, s]));
  const seen = new Set<string>();
  const notes = new Set(
    entries.flatMap((e) => (e.kind === 'note' ? [e.from + '\n' + e.text.trim()] : []))
  );
  for (const item of details.teamHistory ?? []) {
    const original = item.task ? tasks.get(item.task) : undefined;
    const step = original && item.attempt ? { ...original, attempt: item.attempt } : original;
    if ((item.task && !step) || seen.has(item.id)) continue;
    seen.add(item.id);
    const base = { id: 'history-' + item.id, at: item.at, text: item.text };
    if (item.action) entries.push({ ...base, kind: 'action', step });
    else if (step && !notes.has(step.stage + '\n' + item.text.trim()))
      entries.push({ ...base, kind: 'update', step });
  }
  for (const change of details.changes ?? []) {
    if (change.outcome === 'applied')
      entries.push({ kind: 'change', id: 'change-' + change.id, at: change.at, change });
  }
  // Live indicators sit below the conversation. A completed receipt gets its own time.
  const when = (e: Entry) =>
    e.kind === 'step' && e.live ? Number.MAX_SAFE_INTEGER : e.at ? Date.parse(e.at) : 0;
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

// Split after filtering so counts, messages and history refer to the same teammates.
export function teamConversation(entries: Entry[]) {
  const messages: Entry[] = [];
  const live: Extract<Entry, { kind: 'step' }>[] = [];
  const actions: Extract<Entry, { kind: 'action' }>[] = [];
  for (const entry of entries) {
    if (entry.kind === 'action') actions.push(entry);
    else if (entry.kind === 'step' && entry.live) live.push(entry);
    else messages.push(entry);
  }
  return { messages, live, actions };
}
