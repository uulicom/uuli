<script lang="ts">
  import { onMount } from 'svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { exactTokens, formatCompactTokens, formatDuration } from '#lib/ui/format.ts';
  import AgentFace from './AgentFace.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';
  import StopRun from './StopRun.svelte';
  import { agentRole } from './team.ts';
  import { handoffs } from './team-map.ts';
  import { stepPosts, type Entry, type TeamRow } from './team-feed.ts';
  import type { Ticket } from './workflow-activity.ts';

  let {
    rows,
    step,
    updates,
    run,
    back,
    inspect,
    onUpdates,
    onChat,
    onUsage
  }: {
    rows: TeamRow[];
    step: TeamRow;
    updates: Entry[];
    run: Ticket;
    back: () => void;
    inspect: (id: string) => void;
    onUpdates: (step: TeamRow) => void;
    onChat: (post?: string) => void;
    onUsage: () => void;
  } = $props();
  let backButton: HTMLButtonElement;
  let confirming = $state(false);
  const role = $derived(step.role ? agentRole(step.role) : step.step?.specialist);
  const links = $derived(handoffs(rows, step));
  const assignment = $derived(step.stage.item?.brief || step.stage.goal);
  const latest = $derived(
    stepPosts(updates, step.id).findLast(
      (item) => item.kind === 'update' || (item.kind === 'note' && item.from === step.id)
    )
  );
  const summary = $derived(
    step.step?.summary || (latest && 'text' in latest ? latest.text : undefined)
  );
  onMount(() => backButton.focus({ preventScroll: true }));
</script>

{#snippet portrait(row: TeamRow, size: number)}
  {#if row.spec}<WorkerIdentity spec={row.spec} {size} iconOnly />{:else}<AgentFace
      agent={row.agent}
      {size}
    />{/if}
{/snippet}

{#snippet related(label: string, steps: TeamRow[])}
  {#if steps.length}
    <div class="flex items-center gap-1.5 flex-wrap text-caption text-content-secondary">
      <span>{label}</span>
      {#each steps as row (row.id)}
        <button
          type="button"
          title={row.title}
          aria-label={label + ' · ' + row.name + ' · ' + row.title}
          class="flex items-center gap-1.5 rounded-8 p-1.5 hover:bg-surface-card-hover hover:text-content-primary"
          onclick={() => inspect(row.id)}
        >
          {@render portrait(row, 20)}{row.name}
          <Icon name="chevron-right" size={13} />
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

<section
  aria-label="Step details"
  class="step-detail min-w-0 min-h-0 overflow-auto overscroll-contain p-3.5 pt-2 text-small wrap-anywhere"
>
  <div class="max-w-3xl mx-auto">
    <button
      type="button"
      bind:this={backButton}
      class="flex items-center gap-1 rounded-8 px-2 py-1.5 -ms-2 mb-2.5 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary"
      onclick={back}
    >
      <Icon name="chevron-right" size={15} class="rotate-180" />Back to map
    </button>
    <div class="flex items-center gap-2">
      {@render portrait(step, 32)}
      <strong>{step.name}</strong>
      {#if role && role !== step.name}<span class="text-caption text-content-secondary">
          {role}
        </span>{/if}
      <span class="flex items-center gap-1 text-caption font-medium ms-auto {step.tone}">
        {#if step.live}<ActivitySpinner />{:else if step.done}<Icon
            name="check"
            size={14}
          />{:else if step.needs}<Icon name="alert" size={14} />{/if}
        {step.status}
      </span>
    </div>
    <h2 class="mt-4 font-display text-heading font-semibold">{step.title}</h2>
    <div class="flex flex-wrap items-center gap-1.5 text-caption text-content-secondary mt-2">
      Step {step.number}
      {#if step.step?.attempt && step.step.attempt > 1}<span>· Pass {step.step.attempt}</span>{/if}
      {#if step.step?.checks?.length}
        <Icon name="chevron-right" size={12} /><WorkflowChecks
          checks={step.step.checks}
          agent={step.name}
        />
      {/if}
    </div>
    {#if step.needs}
      <button
        type="button"
        class="mt-3 text-content-link hover:underline"
        onclick={() => onChat(step.step ? 'task-' + step.step.taskId : undefined)}
      >
        Review in team chat
      </button>
    {/if}
    {#if summary}
      <p class="copyable text-content-secondary whitespace-pre-wrap mt-3">{summary}</p>
    {/if}
    {#if assignment && assignment !== step.title && assignment !== summary}
      {#if summary}
        <details class="mt-3 text-content-secondary">
          <summary class="cursor-pointer">Assignment</summary>
          <p class="copyable whitespace-pre-wrap mt-1.5">{assignment}</p>
        </details>
      {:else}
        <p class="copyable text-content-secondary whitespace-pre-wrap mt-3">{assignment}</p>
      {/if}
    {/if}
    <div
      class="mt-3 mb-3 pb-3.5 border-b border-border-subtle flex flex-wrap gap-2 items-center text-caption text-content-secondary tabular-nums"
    >
      {#if step.usage}
        <Icon name="clock" size={15} />{formatDuration(step.usage.ms)} ·
        <button
          type="button"
          class="text-content-link hover:underline"
          title={exactTokens(step.usage.tokens)}
          onclick={onUsage}
        >
          {formatCompactTokens(step.usage.tokens)} tokens
        </button>
      {/if}
      {#if step.step?.files}
        <Icon name="code" size={15} />{step.step.files} changed {step.step.files === 1
          ? 'file'
          : 'files'}
      {/if}
    </div>
    {@render related('From', links.from)}
    {@render related('Handed to', links.to)}
    <div class="flex flex-wrap gap-2 mt-4 items-center">
      {#if step.href}
        <a
          class="pressable inline-flex items-center gap-1.5 h-7 px-2.5 rounded-8 {LOOK.secondary}"
          href={step.href}
        >
          <Icon name="chat" size={15} />Open {step.name}’s chat
        </a>
      {/if}
      <Button size="sm" variant="quiet" onclick={() => onUpdates(step)}>Updates</Button>
      {#if step.live && run.managed && run.runstate === 'running'}
        <Button size="sm" variant="quiet" onclick={() => (confirming = !confirming)}>
          Stop team run
        </Button>
      {/if}
    </div>
    {#if confirming && step.live && run.managed && run.runstate === 'running'}
      <div class="mt-3 rounded-10 border border-border-control p-3">
        <p>Stop the entire team’s run?</p>
        <div class="flex gap-2 mt-2">
          <Button size="sm" variant="secondary" onclick={() => (confirming = false)}>Cancel</Button>
          <StopRun {run} />
        </div>
      </div>
    {/if}
  </div>
</section>

<style>
  .step-detail {
    grid-area: 1 / 1;
  }
</style>
