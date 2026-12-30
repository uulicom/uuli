<script lang="ts">
  import Dropdown from '../ui/Dropdown.svelte';
  import { previewSizes } from './web-preview.ts';
  let {
    width = $bindable(),
    actual = $bindable(false),
    scale = 1
  }: { width: number; actual?: boolean; scale?: number } = $props();
  function choose(px: number) {
    width = px;
    actual = false;
  }
</script>

{#if scale < 1 || (actual && width)}
  <button
    class="pressable rounded-6 px-1.5 py-1 text-caption text-content-secondary hover:bg-surface-card-hover tabular-nums"
    type="button"
    title={actual ? 'Fit to pane' : 'View actual size'}
    onclick={() => (actual = !actual)}
  >
    {Math.round(scale * 100)}%
  </button>
{/if}
<div
  role="group"
  aria-label="Preview width"
  class="hidden @min-[560px]:flex shrink-0 items-center gap-0.5 rounded-8 bg-surface-inset p-0.5"
>
  {#each previewSizes as [title, px, height]}
    <button
      type="button"
      aria-pressed={width === px}
      class="pressable text-caption rounded-6 px-2 py-1 {width === px
        ? 'bg-surface-card text-accent-label font-semibold shadow-sm'
        : 'text-content-secondary'}"
      title={px ? px + ' × ' + height + ' CSS pixels' : 'Use the full pane'}
      onclick={() => choose(px)}
    >
      {title}
    </button>
  {/each}
</div>
<div class="shrink-0 @min-[560px]:hidden">
  <Dropdown
    label="Preview width"
    size="sm"
    options={previewSizes.map(([label, value]) => ({ label, value }))}
    value={width}
    onchange={choose}
  />
</div>
