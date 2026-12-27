<script lang="ts">
  import { palette } from './palette.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';

  let { rail = false }: { rail?: boolean } = $props();
  const keys = $derived(platform.shortcut);
</script>

<button
  type="button"
  class="pressable text-small text-content-secondary hover:text-content-primary hover:bg-surface-card-hover flex items-center justify-center rounded-10 {rail
    ? 'size-9 shrink-0'
    : 'h-8 min-w-0 flex-1 gap-1.5 border border-border-subtle bg-surface-card px-2 @container'}"
  title={'Search · ' + keys.label('K')}
  aria-label="Search"
  aria-keyshortcuts={keys.aria('K')}
  aria-haspopup="dialog"
  onclick={() => (palette.open = true)}
>
  <Icon name="search" class="shrink-0" size={rail ? 19 : 16} />
  {#if !rail}
    <span class="hidden flex-1 text-start @[4.5rem]:block">Search</span>
    <kbd class="text-caption text-content-muted hidden @[7rem]:block">{keys.label('K')}</kbd>
  {/if}
</button>
