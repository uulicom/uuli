<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { plainText } from '#lib/ui/markdown.ts';
  let {
    label,
    preview,
    compact = true,
    children
  }: {
    label: string;
    preview: string;
    compact?: boolean;
    children: import('svelte').Snippet;
  } = $props();
</script>

{#if compact}
  <details class="group/coord min-w-0 text-caption text-content-secondary">
    <summary
      class="flex cursor-pointer items-center gap-2 rounded-md py-1 hover:text-content-primary [&::-webkit-details-marker]:hidden"
    >
      <span class="shrink-0 group-open/coord:rotate-90">
        <Icon name="chevron-right" size={13} />
      </span>
      <Icon name="chat" size={14} />
      <span class="max-w-[65%] truncate font-medium">{label}</span>
      {#if preview}
        <span class="min-w-0 flex-1 truncate text-content-muted group-open/coord:hidden">
          {plainText(preview)}
        </span>
      {/if}
    </summary>
    <div class="mt-2 text-content-primary">{@render children()}</div>
  </details>
{:else}
  {@render children()}
{/if}
