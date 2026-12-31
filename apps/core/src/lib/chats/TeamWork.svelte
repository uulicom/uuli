<script lang="ts">
  import type { Snippet } from 'svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    names,
    count,
    expanded = $bindable(false),
    children,
    history
  }: {
    names: string[];
    count: number;
    expanded: boolean;
    children: Snippet;
    history: Snippet;
  } = $props();
  const label = $derived(
    names.length === 0
      ? 'Activity'
      : names.length === 1
        ? names[0] + ' is working'
        : names.length === 2 && names[0] !== names[1]
          ? names.join(' and ') + ' are working'
          : names.length + ' steps running'
  );
</script>

<div class="shrink-0 border-t border-border-subtle px-3 text-small text-content-secondary">
  <button
    type="button"
    class="flex w-full gap-2 items-center text-start py-2.5 px-1 hover:text-content-primary"
    aria-expanded={expanded}
    onclick={() => (expanded = !expanded)}
  >
    {#if names.length}<ActivitySpinner />{:else}<Icon name="activity" size={16} />{/if}
    <span class="truncate">{label}</span>
    <span class="ms-auto text-caption shrink-0">
      {count ? count + (count === 1 ? ' action' : ' actions') : 'Live'}
    </span>
    <Icon name="chevron-down" class={expanded ? 'rotate-180' : ''} size={14} />
  </button>
  {#if expanded}
    <div
      class="overflow-auto overscroll-contain max-h-[30cqb] bg-surface-card rounded-10 border border-border-subtle px-3 wrap-anywhere"
    >
      {@render children()}
      {#if count && names.length}
        <details>
          <summary class="cursor-pointer py-2 text-accent-label">View all activity</summary>
          {@render history()}
        </details>
      {:else if count}
        {@render history()}
      {/if}
    </div>
  {/if}
</div>
