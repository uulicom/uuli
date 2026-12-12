<script lang="ts">
  import type { Snippet } from 'svelte';

  /** A small choice you can press: a filter, a suggestion, a quick date. */
  let {
    pressed = undefined,
    onclick,
    title,
    children
  }: {
    /** Set for a filter that is on or off; leave out for a plain suggestion. */
    pressed?: boolean;
    onclick?: (e: MouseEvent) => void;
    title?: string;
    children: Snippet;
  } = $props();
</script>

<button
  type="button"
  {title}
  aria-pressed={pressed}
  {onclick}
  class="text-small pressable inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 font-medium whitespace-nowrap {pressed
    ? 'bg-surface-inset border-border-strong text-content-primary'
    : 'border-border-subtle text-content-secondary hover:text-content-primary hover:border-border-control hover:bg-surface-card-hover'}"
>
  {@render children()}
</button>
