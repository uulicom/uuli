<script lang="ts">
  import type { Snippet } from 'svelte';
  import Count from './Count.svelte';

  /** A part of a screen: a heading, how many, one line of what it is, and its things. */
  let {
    id,
    title,
    count,
    about,
    actions,
    children
  }: {
    id?: string;
    title: string;
    count?: number;
    about?: string;
    actions?: Snippet;
    children: Snippet;
  } = $props();
</script>

<section {id} class="flex scroll-mt-16 flex-col gap-3" aria-label={title}>
  <div class="flex flex-wrap items-end gap-x-4 gap-y-1">
    <div class="min-w-0 flex-1">
      <h2 class="text-heading font-semibold">
        {title}
        {#if count !== undefined}
          <Count value={count} class="text-content-muted ms-1 font-sans font-normal" />
        {/if}
      </h2>
      {#if about}<p class="text-content-muted text-small mt-0.5">{about}</p>{/if}
    </div>
    {#if actions}<div class="flex shrink-0 items-center gap-1">{@render actions()}</div>{/if}
  </div>
  {@render children()}
</section>
