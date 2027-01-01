<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * One screen inside the sheet. Every screen opens the same way: its name, then one sentence
   * that answers the question the person came with, then at most a couple of actions. `width`
   * is how wide its content may run: `read` for lists and settings, `wide` for boards, `full`
   * for a grid of cards that uses the whole window, its header at the start edge.
   */
  let {
    title,
    lede,
    width = 'read',
    actions,
    lead,
    children
  }: {
    title: string;
    /** The answer, in a sentence. A snippet when it needs more than words. */
    lede?: string | Snippet;
    width?: 'read' | 'mid' | 'wide' | 'full';
    actions?: Snippet;
    /** Something before the title: an optional illustration. */
    lead?: Snippet;
    /** Left out only where the whole screen cannot work here and its lede says why. */
    children?: Snippet;
  } = $props();

  const widths = {
    read: 'max-w-[46rem]',
    mid: 'max-w-[60rem]',
    wide: 'max-w-[76rem]',
    full: 'max-w-[120rem]'
  };
</script>

<main class="h-full overflow-y-auto">
  <div
    class="settle-in flex w-full flex-col gap-7 px-6 pt-11 pb-14 md:px-9 {widths[width]} {width ===
    'full'
      ? ''
      : 'mx-auto'}"
  >
    <header class="flex flex-wrap items-end gap-x-6 gap-y-3">
      {#if lead}{@render lead()}{/if}
      <div class="min-w-0 flex-1 basis-80">
        <h1 class="text-title font-bold">{title}</h1>
        {#if typeof lede === 'string'}
          <p class="text-content-secondary text-body mt-1 max-w-[42rem]">{lede}</p>
        {:else if lede}
          <div class="text-content-secondary text-body mt-1 max-w-[42rem]">{@render lede()}</div>
        {/if}
      </div>
      {#if actions}
        <div class="flex max-w-full shrink-0 items-center gap-2">{@render actions()}</div>
      {/if}
    </header>
    {@render children?.()}
  </div>
</main>
