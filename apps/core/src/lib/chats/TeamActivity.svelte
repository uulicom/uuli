<script lang="ts">
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ago } from '#lib/keepers/types.ts';
  import RunMode from './RunMode.svelte';
  import AgentFace from './AgentFace.svelte';
  import { elapsed } from './activity.ts';
  import type { TeamLibrary } from './team.ts';
  import {
    actionLabel,
    needsChat,
    type activityGroups,
    type Review,
    ticketLabel,
    type Ticket,
    workerFace
  } from './workflow-activity.ts';

  let {
    groups,
    pending,
    library,
    startTask,
    now,
    activity,
    open,
    loading,
    fault,
    board
  }: {
    groups: ReturnType<typeof activityGroups>;
    pending: ReadonlySet<string>;
    library?: TeamLibrary;
    startTask?: () => void;
    now: number;
    activity: string;
    open: Review;
    loading: boolean;
    fault: boolean;
    board: () => void;
  } = $props();
  const waiting = $derived(groups.waiting.length);
  const running = $derived(groups.running.length);
  const batches = $derived.by(() => {
    const groupsByBatch = new Map<string, Ticket[]>();
    for (const ticket of [...groups.running, ...groups.waiting]) {
      if (
        !ticket.batchId ||
        ticket.private ||
        !ticket.managed ||
        (ticket.runstate === 'waiting_gate' && ticket.idx === ticket.chain.length - 1)
      )
        continue;
      const members = groupsByBatch.get(ticket.batchId) ?? [];
      if (ticket.hasBuilder && !members[0]?.hasBuilder) members.unshift(ticket);
      else members.push(ticket);
      groupsByBatch.set(ticket.batchId, members);
    }
    return [...groupsByBatch.values()].filter((group) => group.length > 1);
  });
  const hasRuns = $derived(waiting || running || groups.stopped.length || groups.completed.length);
  function describe(t: Ticket, name: string) {
    if (t.private) return 'Open the private chat for details.';
    if (needsChat(t, pending)) return name + ' needs your input in chat.';
    if (t.runstate === 'waiting_alignment') return name + ' has a plan for you to approve.';
    if (t.runstate === 'waiting_gate') return name + ' is ready for your review.';
    if (t.runstate === 'needs_user') return name + ' needs your guidance.';
    if (t.runstate === 'paused_quota') return name + ' reached a usage limit.';
    if (t.runstate === 'running' && t.status === 'running')
      return [name, t.stage, t.goal].filter(Boolean).join(' · ');
    return [name, t.stage, ticketLabel(t)].filter(Boolean).join(' · ');
  }
</script>

{#snippet tasks(items: Ticket[], needs = false)}
  <ul
    class="rounded-14 border divide-y divide-border-subtle {needs
      ? 'border-accent-line'
      : 'border-border-subtle'}"
  >
    {#each items as t, i (t.id)}
      {@const agent = workerFace(
        [...(library?.agents ?? []), ...(library?.removed ?? [])],
        t.agent,
        t.specialist
      )}
      {@const action = actionLabel(t, pending)}
      {@const watch = t.private
        ? '/chats/' + t.child
        : activity + '&run=' + encodeURIComponent(t.id)}
      {@const variant = needs && !i ? 'primary' : 'secondary'}
      <li class="task flex items-center gap-3.5 px-5 py-4.5">
        <AgentFace {agent} size={42} />
        <div class="min-w-0 flex-1">
          <a
            href={watch}
            class="font-semibold text-reading hover:underline line-clamp-2 wrap-anywhere"
          >
            {t.title}
          </a>
          <p class="mt-1 text-body text-content-secondary line-clamp-2 wrap-anywhere">
            {describe(t, agent.name)}{#if library?.removed?.some((a) => a.id === t.agent)}
              <span class="text-small text-content-secondary">Removed</span>{/if}
          </p>
          {#if t.alert}<p class="text-small text-status-caution-label">Token alert reached</p>{/if}
        </div>
        <span class="when text-small tabular-nums text-content-secondary me-1.5">
          {needs || t.finished
            ? ago(t.updated ?? t.finished ?? t.started, now)
            : elapsed(now - Date.parse(t.started))}
        </span>
        {#if needs && action && !t.private && !needsChat(t, pending)}
          <Button class="min-w-31" {variant} onclick={(e) => open(t, e)}>{action}</Button>
        {:else}
          <a
            class="pressable inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-10 text-body h-8.5 px-3.5 {needs
              ? 'min-w-31'
              : 'min-w-20'} {LOOK[variant]}"
            href={needs && action ? '/chats/' + t.child : watch}
          >
            {(needs && action) || (t.private ? 'Open chat' : t.finished ? 'View' : 'Watch')}
          </a>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet switchBoard()}
  <button
    type="button"
    class="inline-flex items-center gap-2 text-content-link text-body font-medium hover:underline"
    onclick={board}
  >
    Show board <Icon name="layers" size={15} />
  </button>
{/snippet}

<section class="activity mx-auto max-w-[59rem] px-5 sm:px-8 py-11 grid gap-7" aria-label="Activity">
  <header class="flex gap-4 items-center justify-between flex-wrap">
    <div>
      <h1 class="font-display font-bold text-display">Activity</h1>
      <p class="text-content-secondary text-reading mt-1.5">
        {#if loading}Loading tasks…
        {:else if waiting}{waiting === 1 ? 'One task needs' : waiting + ' tasks need'} your input.
          {#if running}{running === 1 ? 'One more is' : running + ' more are'} in progress.{/if}
        {:else if running}{running === 1 ? 'One task is' : running + ' tasks are'} in progress.
        {:else if hasRuns}You’re all caught up.
        {:else}Follow your team’s work and review the results here.{/if}
      </p>
    </div>
    {#if startTask}
      <Button variant={hasRuns ? 'secondary' : 'primary'} onclick={() => startTask?.()}>
        <Icon name="plus" />Start a task
      </Button>
    {/if}
  </header>
  {#each batches as batch (batch[0].batchId)}
    <div class="flex items-center gap-3 justify-between">
      <span class="truncate text-small text-content-secondary">
        {batch[0].title} and {batch.length - 1} more in this batch
      </span>
      <RunMode ticket={batch[0]} batch />
    </div>
  {/each}
  {#if waiting}
    <div class="grid gap-3">
      <div class="flex justify-between items-center">
        <h2 class="font-display text-heading font-semibold">Needs you</h2>
        {#if !running}{@render switchBoard()}{/if}
      </div>
      {@render tasks(groups.waiting, true)}
    </div>
  {/if}
  {#if running}
    <div class="grid gap-3">
      <div class="flex justify-between items-center">
        <h2 class="font-display text-heading font-semibold">In progress</h2>
        {@render switchBoard()}
      </div>
      {@render tasks(groups.running)}
    </div>
  {/if}
  {#each ['Completed', 'Stopped'] as label}
    {@const items = label === 'Completed' ? groups.completed : groups.stopped}
    {#if items.length}
      <details>
        <summary class="cursor-pointer text-body font-semibold text-content-secondary">
          {label}
          <span class="ms-1 text-small font-normal">
            {items.length}
            {items.length === 1 ? 'task' : 'tasks'}
          </span>
        </summary>
        <div class="mt-3">{@render tasks(items)}</div>
      </details>
    {/if}
  {/each}
  {#if !running && !waiting && hasRuns}{@render switchBoard()}{/if}
  {#if !hasRuns && !loading && !fault}
    <div class="rounded-14 border border-border-subtle py-12 px-5 text-center">
      <Icon name="people" size={28} class="mx-auto text-accent-label" />
      <h2 class="font-display font-semibold text-heading mt-3">No tasks yet</h2>
      <p class="text-content-secondary mt-1">
        Start a workflow to see each handoff and know when your team needs you.
      </p>
    </div>
  {/if}
</section>

<style>
  .activity {
    container-type: inline-size;
  }
  @container (max-width:36rem) {
    .when {
      display: none;
    }
    .task {
      padding-inline: 0.875rem;
      gap: 0.75rem;
    }
  }
  @container (max-width:26rem) {
    .task {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
    }
    .task > :global(:last-child) {
      grid-column: 2;
      justify-self: start;
    }
  }
</style>
