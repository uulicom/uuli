<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  /** One quiet line for what is shut until asked for: a chevron, `children`, and Show or Hide. */
  let { open, onclick, children }: { open: boolean; onclick: () => void; children: Snippet } =
    $props();
</script>

<button
  type="button"
  class="pressable text-content-muted hover:text-content-primary text-small group flex w-fit items-center gap-1.5 rounded-6 text-start"
  aria-expanded={open}
  {onclick}
>
  <Icon
    name="chevron-right"
    size={14}
    class="ease-out-soft transition-transform duration-(--motion-fast) {open
      ? 'rotate-90'
      : 'rtl:rotate-180'}"
  />
  <span>{@render children()}</span>
  <span class="text-content-secondary group-hover:text-content-primary font-medium">
    {open ? 'Hide' : 'Show'}
  </span>
</button>
