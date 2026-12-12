<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';

  /** Nothing here yet: say so kindly, and say what will fill it. */
  let { icon, title, children }: { icon?: IconName; title: string; children?: Snippet } = $props();
</script>

<div
  class="border-border-subtle text-content-muted flex items-start gap-3 rounded-14 border border-dashed px-4 py-3.5"
>
  {#if icon}<Icon name={icon} class="mt-0.5" />{/if}
  <div class="min-w-0">
    <p class="text-content-secondary text-body font-medium">{title}</p>
    {#if children}<p class="text-small mt-0.5">{@render children()}</p>{/if}
  </div>
</div>
