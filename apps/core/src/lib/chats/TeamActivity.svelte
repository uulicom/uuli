<script lang="ts">
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { watch } from '#lib/shell/watch.svelte.ts';
  import NoAI from '#lib/chats/NoAI.svelte';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { ago } from '#lib/keepers/types.ts';
  import RunMode from './RunMode.svelte';
  import AgentFace from './AgentFace.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import WaitInfo from './WaitInfo.svelte';
  import { formatDuration, formatCompactTokens, exactTokens } from '#lib/ui/format.ts';
  import { agentsLink, type TeamLibrary } from './team.ts';
  import {
    actionLabel,
    canChangeRunMode,
    needsChat,
    type activityGroups,
    type Review,
    ticketLabel,
    ticketState,
    type Ticket,
    workerFace
  } from './workflow-activity.ts';

  const setup = $derived(watch.view?.chatSetup);

  let {
    groups,
    pending,
    library,
    startTask,
    now,
    folder,
    open,
    loading,
    fault,
    heading = $bindable(),
    view = $bindable(),
    layout
  }: {
    groups: ReturnType<typeof activityGroups>;
    pending: ReadonlySet<string>;
    library?: TeamLibrary;
    startTask?: () => void;
    now: number;
    folder: string;
    open: Review;
    loading: boolean;
    fault: boolean;
    heading?: HTMLHeadingElement;
    view: string;
    layout: import('svelte').Snippet<[Ticket[]]>;
  } = $props();
  const activity = $derived(agentsLink(folder, 'activity'));
  const waiting = $derived(groups.waiting.length);
  const running = $derived(groups.running.length);
  const labels = {
    waiting: 'Needs you',
    running: 'In progress',
    completed: 'Completed',
    stopped: 'Stopped'
  };
  type Filter = keyof typeof labels | 'all';
  const filters: Filter[] = ['all', 'waiting', 'running', 'completed', 'stopped'];
  const layouts = ['List', 'Board', 'Flow'].map((id) => ({ id, label: id }));
  let filter = $state<Filter>('all');
  const all = $derived([
    ...groups.waiting,
    ...groups.running,
    ...groups.completed,
    ...groups.stopped
  ]);
  const visible = $derived(filter === 'all' ? all : groups[filter]);
  const waitingIds = $derived(new Set(groups.waiting.map((t) => t.id)));
  const active = $derived(new Set([...groups.waiting, ...groups.running].map((t) => t.id)));
  const roster = $derived([...(library?.agents ?? []), ...(library?.removed ?? [])]);
  const collections = $derived.by(() => {
    const sets = new Map<string, Ticket[]>();
    for (const t of visible) {
      if (!active.has(t.id)) continue;
      const key = t.batchId && !t.private ? 'batch-' + t.batchId : t.id;
      const items = sets.get(key) ?? [];
      items.push(t);
      sets.set(key, items);
    }
    return [...sets].map(([key, items]) => {
      const batch = !items[0].private && items[0].batchId;
      const peers = batch ? all.filter((t) => !t.private && t.batchId === batch) : [];
      const adjustable = peers.filter(canChangeRunMode);
      const control = adjustable.find((t) => t.hasBuilder) ?? adjustable[0] ?? items[0];
      const counts = new Map<string, number>();
      for (const t of peers) {
        const status = waitingIds.has(t.id)
          ? 'need input'
          : t.runstate === 'completed'
            ? 'completed'
            : !active.has(t.id)
              ? 'stopped'
              : ['waiting_parent', 'queued'].includes(ticketState(t))
                ? 'waiting'
                : 'running';
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
      const summary = Array.from(
        counts,
        ([state, n]) => n + ' ' + (n === 1 && state === 'need input' ? 'needs input' : state)
      ).join(' · ');
      return { key, items, control, summary, count: peers.length };
    });
  });
  function describe(t: Ticket, name: string) {
    if (t.private) return 'Open the private chat for details.';
    if (needsChat(t, pending)) return name + ' needs your input in chat.';
    if (t.runstate === 'waiting_alignment') return name + ' has a plan for you to approve.';
    if (t.runstate === 'waiting_gate') return name + ' is ready for your review.';
    if (t.runstate === 'needs_user') return name + ' needs your guidance.';
    if (t.runstate === 'paused_quota') return name + ' reached a usage limit.';
    if (t.runstate === 'running' && t.status === 'failed')
      return name + ' couldn’t finish “' + t.stage + '”. Open Team chat to review the step.';
    if (t.runstate === 'running' && t.status === 'running')
      return t.goal && t.goal !== t.title
        ? name + ' · ' + t.goal
        : name + ' is working on ' + t.stage + '.';
    return t.waitReason
      ? name + ' is waiting to start.'
      : [name, t.summary || t.goal].filter(Boolean).join(' · ');
  }
</script>

{#snippet tasks(items: Ticket[])}
  <ul class="divide-y divide-border-subtle">
    {#each items as t (t.id)}
      {const needs = $derived(waitingIds.has(t.id))}
      {const live = $derived(active.has(t.id))}
      {const working = $derived(
        live &&
          !needs &&
          (t.status === 'running' || t.parentState === 'coordinating') &&
          !t.waitReason
      )}
      {const complete = $derived(!live && t.runstate === 'completed')}
      {const agent = $derived(workerFace(roster, t.agent, t.specialist))}
      {const action = $derived(needs && actionLabel(t, pending))}
      {const watch = $derived(
        t.private ? '/chats/' + t.child : activity + '&run=' + encodeURIComponent(t.id)
      )}
      {const status = $derived(
        needsChat(t, pending)
          ? 'Needs input'
          : t.waitReason
            ? 'Waiting'
            : needs
              ? ticketLabel(t)
              : complete
                ? 'Completed'
                : live
                  ? ticketLabel(t)
                  : 'Stopped'
      )}
      {const tokens = $derived(Number(t.tokens))}
      {const variant = $derived(needs && t === groups.waiting[0] ? 'primary' : 'secondary')}
      <li class="task grid items-center gap-x-4 gap-y-3 px-5 py-4 hover:bg-surface-card-hover">
        <span class="relative self-start inline-flex mt-0.5">
          {#if ticketState(t) === 'waiting_parent' && !t.private}
            {#if t.parentAgent}<AgentFace agent={t.parentAgent} size={40} />{:else}<MarkCircle
                size={40}
                label=""
              />{/if}
          {:else if t.spec && !t.private}<WorkerIdentity spec={t.spec} size={40} iconOnly />{:else}
            <AgentFace
              agent={{
                ...agent,
                icon: t.icon || agent.icon || agent.id.replace(/^builtin-/, 'portrait:')
              }}
              size={40}
            />
          {/if}
          <span
            class="absolute -end-0.5 [inset-block-end:-0.125rem] size-3.5 grid place-items-center rounded-full ring-2 ring-surface-card {needs
              ? 'bg-status-caution'
              : complete
                ? 'bg-status-success-surface text-status-success-label'
                : working
                  ? 'bg-accent'
                  : 'bg-surface-inset'}"
          >
            {#if complete}<Icon name="check" size={12} />{:else if working}<span
                class="pulse size-full rounded-full bg-accent"
              ></span>{/if}
          </span>
        </span>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <a
              class="text-reading font-semibold hover:underline line-clamp-2 wrap-anywhere"
              href={watch}
            >
              {t.title}
            </a>
            <span
              class="inline-flex items-center rounded-full px-2 py-0.5 font-medium text-caption {needs
                ? 'bg-status-caution-surface text-status-caution-label'
                : complete
                  ? 'bg-status-success-surface text-status-success-label'
                  : working
                    ? 'bg-accent-surface text-accent-label'
                    : 'bg-surface-inset text-content-secondary'}"
            >
              {status}{#if t.waitReason}<WaitInfo ticket={t} onSwitch={(e) => open(t, e)} />{/if}
            </span>
            {#if !t.private && t.folderName}<span
                class="inline-flex max-w-full items-center gap-1 text-caption text-content-secondary"
              >
                <Icon name="folder" size={13} /><span class="truncate">{t.folderName}</span>
              </span>{/if}
          </div>
          <p class="mt-1 text-small text-content-secondary line-clamp-2 wrap-anywhere">
            {#if t.spec && !t.private}<WorkerIdentity spec={t.spec} textOnly />{:else}{describe(
                t,
                agent.name
              )}{/if}{#if library?.removed?.some((a) => a.id === t.agent)}
              · Removed{/if}
          </p>
          {#if !t.private}
            <ol
              class="mt-2 flex flex-wrap gap-y-1 items-center text-caption text-content-secondary"
              aria-label="Stage progress"
            >
              {#each t.chain as name, i}
                {const done = $derived(complete || i < t.idx)}
                {const current = $derived(live && i === t.idx)}
                <li
                  aria-current={current ? 'step' : undefined}
                  class={[
                    'inline-flex items-center gap-1 wrap-anywhere',
                    { 'text-accent-label': current, 'font-semibold': current }
                  ]}
                >
                  {#if i}<Icon
                      name="chevron-right"
                      size={12}
                      class="mx-1.5 text-content-muted"
                    />{/if}
                  {#if done}<Icon name="check" class="text-status-success-label" size={13} />
                  {:else}<span
                      class="mx-0.5 size-1.5 shrink-0 rounded-full {current
                        ? 'bg-accent'
                        : 'border border-border-strong'}"
                    ></span>{/if}
                  {name}
                </li>
              {/each}
            </ol>
            {#if t.alert}<span
                class="inline-block mt-1 rounded-6 px-1.5 text-caption bg-status-caution-surface text-status-caution-label"
              >
                Token alert reached
              </span>{/if}
          {/if}
        </div>
        <div class="meta grid gap-1 text-end text-caption text-content-secondary">
          <span title={ago(t.finished ?? t.updated ?? t.started, now)}>
            {formatDuration((t.finished ? Date.parse(t.finished) : now) - Date.parse(t.started))}
          </span>
          {#if tokens && !t.private}<span title={exactTokens(tokens)}>
              {formatCompactTokens(tokens)} tokens
            </span>{/if}
          {#if live && !t.private}<RunMode ticket={t} />{/if}
        </div>
        <div class="action">
          {#if action && !t.private && !needsChat(t, pending)}
            <Button class="w-full" {variant} onclick={(e) => open(t, e)}>{action}</Button>
          {:else}
            <a
              class="pressable inline-flex w-full items-center justify-center whitespace-nowrap rounded-10 text-body h-8.5 px-3 {LOOK[
                variant
              ]}"
              href={action ? '/chats/' + t.child : watch}
            >
              {action || (t.private ? 'Open chat' : live ? 'Watch' : 'View')}
            </a>
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/snippet}

<section aria-label="Activity" class="activity mx-auto grid gap-6 px-5 sm:px-8 py-10 tabular-nums">
  <header class="flex items-center justify-between flex-wrap gap-4">
    <div>
      <h1 bind:this={heading} tabindex="-1" class="font-display font-bold text-display">
        Activity
      </h1>
      <p class="text-content-secondary text-reading mt-1">
        {#if loading}Loading tasks…
        {:else if waiting}{waiting}
          {waiting === 1 ? 'task needs' : 'tasks need'} your input.
          {#if running}{running} more {running === 1 ? 'is' : 'are'} in progress.{/if}
        {:else if running}{running} {running === 1 ? 'task is' : 'tasks are'} in progress.
        {:else if all.length}You’re all caught up.{/if}
      </p>
    </div>
    {#if all.length}
      <div class="flex items-center gap-3 flex-wrap">
        <Segmented label="Layout" options={layouts} bind:value={view} />
        {#if startTask && !setup}<Button
            variant={waiting ? 'secondary' : 'primary'}
            onclick={startTask}
          >
            <Icon name="plus" />Start a task
          </Button>{/if}
      </div>
    {/if}
  </header>
  {#if all.length}
    <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Filter tasks">
      {#each filters as id}
        <button
          type="button"
          aria-pressed={filter === id}
          onclick={() => (filter = id)}
          class="flex items-center gap-2 text-small rounded-full px-3 py-1.5 font-medium {filter ===
          id
            ? 'bg-accent-surface text-accent-label'
            : 'text-content-secondary hover:bg-surface-card-hover'}"
        >
          {id === 'all' ? 'All' : labels[id]}
          <span class="text-caption">{id === 'all' ? all.length : groups[id].length}</span>
        </button>
      {/each}
    </div>
    {#if !visible.length}
      <div class="grid gap-2 justify-items-center py-12 text-content-secondary">
        <p>No tasks match this filter.</p>
        <button class="text-content-link text-small" onclick={() => (filter = 'all')}>
          Show all tasks
        </button>
      </div>
    {:else if view !== 'List'}
      {@render layout(visible)}
    {:else}
      {#if collections.length}
        <div class="grid gap-3 min-w-0">
          {#each collections as set (set.key)}
            <div class="card">
              {#if set.count > 1}
                <div
                  class="flex flex-wrap items-center justify-between gap-2 rounded-t-14 border-b border-border-subtle bg-surface-sunken/60 px-5 py-3"
                >
                  <div class="flex items-center gap-2 text-small flex-wrap">
                    <Icon name="layers" size={15} />
                    <strong>{set.control.initiativeTitle ?? 'Batch'} · {set.count} tasks</strong>
                    <span class="text-content-secondary">{set.summary}</span>
                  </div>
                </div>
              {/if}
              {@render tasks(set.items)}
            </div>
          {/each}
        </div>
      {/if}
      {#each ['completed', 'stopped'] as key}
        {const items = $derived(key === 'completed' ? groups.completed : groups.stopped)}
        {#if items.length && (filter === key || filter === 'all')}
          {#key filter}
            <details class="card group" open={filter === key}>
              <summary
                class="cursor-pointer list-none flex flex-wrap items-center gap-2 px-5 py-4 text-small text-content-secondary hover:text-content-primary rounded-14"
              >
                <Icon name="chevron-right" size={15} class="group-open:rotate-90" />
                <strong class="text-body">{key === 'completed' ? 'Completed' : 'Stopped'}</strong>
                <span class="rounded-full bg-surface-inset px-2">{items.length}</span>
                <span class="ms-auto text-caption">
                  Latest {ago(items[0].finished ?? items[0].updated ?? items[0].started, now)}
                </span>
              </summary>
              {@render tasks(items)}
            </details>
          {/key}
        {/if}
      {/each}
    {/if}
  {:else if !loading && !fault}
    <div class="grid justify-items-center gap-3 py-16 px-4 text-center">
      <MarkCircle size={56} label="" />
      <h2 class="font-display font-semibold text-heading">No tasks yet</h2>
      <p class="text-content-secondary text-body max-w-sm">
        {#if platform.worktreeHandoffs}
          Start a task to follow each handoff and see when your team needs you.
        {:else}
          Workflow runs are unavailable on {platform.words.system}. To work with an agent,
          <a class="text-accent-label hover:underline" href={agentsLink(folder, 'team')}>
            open My agents
          </a>
          and send a message.
        {/if}
      </p>
      {#if startTask && !setup}<Button class="mt-2" onclick={startTask}>
          <Icon name="plus" />Start a task
        </Button>{/if}
      {#if !library?.workflows.length}<a
          class="text-small text-content-link"
          href={agentsLink(folder, 'workflows')}
        >
          Explore workflows
        </a>{/if}
    </div>
  {/if}
</section>

<style>
  .activity {
    container-type: inline-size;
    max-inline-size: 68rem;
    grid-template-columns: minmax(0, 1fr);
  }
  .task {
    grid-template-columns: auto minmax(0, 1fr) auto 8.75rem;
    transition: background-color var(--motion-fast) var(--ease-out-soft);
  }
  .task:first-child {
    border-start-start-radius: var(--radius-14);
    border-start-end-radius: var(--radius-14);
  }
  .task:last-child {
    border-end-start-radius: var(--radius-14);
    border-end-end-radius: var(--radius-14);
  }
  summary::-webkit-details-marker {
    display: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    .pulse {
      animation: breathe calc(var(--motion-ambient) * 2) ease-out infinite;
    }
  }
  @keyframes breathe {
    from {
      opacity: 0.6;
    }
    to {
      opacity: 0;
      transform: scale(1.8);
    }
  }
  @container (max-width:43rem) {
    .task {
      grid-template-columns: auto minmax(0, 1fr);
      column-gap: 0.75rem;
      padding-inline: 1rem;
    }
    .meta,
    .action {
      grid-column: 2;
    }
    .meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    .action {
      justify-self: start;
    }
  }
</style>
