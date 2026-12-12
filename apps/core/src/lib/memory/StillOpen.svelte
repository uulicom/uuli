<script lang="ts" generics="T extends { open?: true }">
  import type { Snippet } from 'svelte';
  import { STILL_OPEN } from './still-open.ts';

  /**
   * "Still open" in Memory: what Uuli worked out from asks and promises not done yet
   * (`still-open.ts`). The page passes its own heading and rows, so these lines look and select
   * like the rest of Memory. Nothing shows when there are none.
   */
  let {
    things,
    heading,
    rows
  }: {
    /** The lines marked open, as `stillOpen` splits them. */
    things: T[];
    heading: Snippet<[string, number, string]>;
    rows: Snippet<[T[]]>;
  } = $props();
</script>

{#if things.length}
  <section class="flex flex-col gap-3" aria-label={STILL_OPEN.title}>
    {@render heading(STILL_OPEN.title, things.length, STILL_OPEN.about)}
    {@render rows(things)}
  </section>
{/if}
