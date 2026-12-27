<script lang="ts">
  import Icon from './Icon.svelte';
  let { label, back }: { label: string; back: () => void } = $props();
</script>

<div
  class="flex items-center gap-2 px-3 py-2 text-small text-content-secondary border-b border-border-subtle"
>
  <button
    class="pressable flex items-center gap-1.5 rounded-8 px-2 h-8 text-accent-label font-semibold hover:bg-accent-surface"
    onclick={back}
    title="Backspace in an empty search"
  >
    <Icon name="chevron-right" class="rotate-180 rtl:rotate-0" size={15} /> Chats &amp; projects
  </button>
  <Icon name="chevron-right" size={13} class="shrink-0 rtl:rotate-180" />
  <span class="truncate">{label}</span>
  <kbd class="ms-auto text-caption text-content-muted max-sm:hidden">Backspace</kbd>
</div>
