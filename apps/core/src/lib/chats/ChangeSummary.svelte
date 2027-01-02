<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import ChangeCard from './ChangeCard.svelte';
  import { changeSummary, commandHeading, commandResult, proposedAction } from './change-head.ts';
  import type { WorkSet } from './work.svelte.ts';

  let {
    sets,
    chat,
    latest = false,
    reviewable = false,
    drafts = []
  }: {
    reviewable?: boolean;
    latest?: boolean;
    sets: WorkSet[];
    chat: string;
    drafts?: { text: string }[];
  } = $props();
  const summary = $derived(changeSummary(sets));
  const split = $derived(
    new Set(
      summary.visible.map((s) => s.id).filter((id) => summary.folded.some((s) => s.id === id))
    )
  );
  let expanded = $state(false);
  let showRuns = $state(false);
</script>

{#if summary.activity.length}
  {const heading = $derived(commandHeading(summary.activity))}
  <div class="text-small text-content-secondary min-w-0">
    <button
      type="button"
      class="pressable hover:bg-surface-card-hover flex w-full min-w-0 items-center gap-2 rounded-8 py-1.5 px-2 text-start"
      aria-expanded={showRuns}
      onclick={() => (showRuns = !showRuns)}
    >
      <Icon name={showRuns ? 'chevron-down' : 'chevron-right'} size={15} class="shrink-0" />
      <Icon name="terminal" size={16} class="shrink-0" />
      <span class="font-medium">{heading.title}</span>
      {#if heading.status}
        <span
          class={['text-caption', { 'text-status-caution-label': heading.status !== 'Passed' }]}
        >
          · {heading.status}
        </span>
      {/if}
    </button>
    {#if showRuns}
      <div class="ms-4 border-s border-border-control ps-4 py-1">
        <p class="text-caption text-content-muted">No file changes recorded</p>
        <ol class="divide-y divide-border-subtle">
          {#each summary.activity as item (item.id)}
            <li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
              <code
                class="copyable text-caption text-content-primary min-w-0 flex-auto whitespace-pre-wrap wrap-anywhere"
              >
                {item.command || proposedAction(item)}
              </code>
              <span class="text-caption ms-auto">
                {commandResult(item)}{item.seconds === undefined ? '' : ' · ' + item.seconds + ' s'}
              </span>
              {#if item.note}<p class="text-caption w-full wrap-anywhere">{item.note}</p>{/if}
            </li>
          {/each}
        </ol>
      </div>
    {/if}
  </div>
{/if}
{#each summary.visible as set (set.code ?? set.id)}
  <ChangeCard
    {reviewable}
    wholeSet={!set.partial && !split.has(set.id)}
    {set}
    {chat}
    {drafts}
    {latest}
  />
{/each}
{#if summary.folded.length}
  <div class="flex min-w-0 flex-col gap-2">
    <button
      type="button"
      class="pressable text-small bg-surface-card hover:bg-surface-card-hover border-border-subtle flex min-w-0 items-center gap-2 rounded-10 border px-3 py-2 text-start"
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}
    >
      <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={15} class="shrink-0" />
      <Icon name="layers" size={16} class="text-status-success-label shrink-0" />
      <span class="font-medium">{summary.label}</span>
      {#if summary.file}
        <span class="text-content-secondary min-w-0 truncate" title={summary.file}>
          · {summary.file.split('/').at(-1)}
        </span>
      {/if}
    </button>
    {#if expanded}
      {#each summary.folded as set (set.id)}
        <ChangeCard
          {reviewable}
          wholeSet={!set.partial && !split.has(set.id)}
          {set}
          {chat}
          {drafts}
        />
      {/each}
    {/if}
  </div>
{/if}
