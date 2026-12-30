<script lang="ts">
  import { marks, markPath, type ProviderMarkId } from './provider-marks.ts';

  let { id, size = 16 }: { id: ProviderMarkId; size?: number } = $props();
  const mark = $derived(marks[id]);
</script>

<span
  role="img"
  aria-label={mark.label}
  title={mark.label}
  class="inline-flex shrink-0 items-center justify-center"
  style:inline-size={size + 'px'}
  style:block-size={size + 'px'}
>
  {#if 'color' in mark}
    <img
      src={markPath(id)}
      alt=""
      width={size}
      height={size}
      class="size-full object-contain"
      class:kimi={id === 'kimi-code'}
    />
  {:else}
    <span
      class="size-full bg-current mask-contain mask-center mask-no-repeat"
      style:background-color={id === 'claude' ? 'var(--color-provider-claude-mark)' : undefined}
      style:mask-image={'url(' + markPath(id) + ')'}
    ></span>
  {/if}
</span>

<style>
  :global(.dark) .kimi {
    filter: invert(1) hue-rotate(180deg);
  }
</style>
