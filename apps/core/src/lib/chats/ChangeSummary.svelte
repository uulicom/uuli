<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import ChangeCard from './ChangeCard.svelte';
  import { changeSummary } from './change-head.ts';
  import type { WorkSet } from './work.svelte.ts';

  let {
    sets,
    chat,
    drafts = []
  }: { sets: WorkSet[]; chat: string; drafts?: { text: string }[] } = $props();
  const summary = $derived(changeSummary(sets));
  const split = $derived(
    new Set(
      summary.visible.map((s) => s.id).filter((id) => summary.folded.some((s) => s.id === id))
    )
  );
  let expanded = $state(false);
</script>

{#each summary.visible as set (set.code ?? set.id)}
  <ChangeCard wholeSet={!set.partial && !split.has(set.id)} {set} {chat} {drafts} />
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
        <ChangeCard wholeSet={!set.partial && !split.has(set.id)} {set} {chat} {drafts} />
      {/each}
    {/if}
  </div>
{/if}
