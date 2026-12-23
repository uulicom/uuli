<script lang="ts">
  import type { WorkerSpec } from '../permits/types.ts';
  import { AI_NAME } from '../settings/words.ts';
  import { modes } from './models.ts';

  let {
    spec,
    size = 30,
    iconOnly = false,
    textOnly = false,
    workspace
  }: {
    spec: WorkerSpec;
    size?: number;
    iconOnly?: boolean;
    textOnly?: boolean;
    workspace?: string;
  } = $props();
  const name = $derived(AI_NAME[spec.provider]);
  const caption = $derived(
    [
      spec.model || 'Default model',
      spec.reasoning,
      spec.mode === 'auto' ? 'Auto' : modes.find((m) => m.value === spec.mode)?.label,
      workspace
    ]
      .filter(Boolean)
      .join(' · ')
  );
</script>

<span
  class="inline-flex min-w-0 max-w-full items-center gap-2 align-middle"
  title={name + ' · ' + caption}
>
  {#if !textOnly}
    <span
      class="mark inline-grid place-items-center rounded-full border border-border-subtle bg-surface-card text-content-primary shrink-0"
      style:--size={size + 'px'}
      aria-hidden="true"
    >
      {#if spec.provider === 'agy'}
        <img alt="" src="/agy-mark.svg" />
      {:else}
        <span class="glyph" style:mask-image={'url(/' + spec.provider + '-mark.svg)'}></span>
      {/if}
    </span>
  {/if}
  {#if iconOnly}
    <span class="sr-only">{name} · {caption}</span>
  {:else}
    <span class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-start">
      <strong class="text-content-primary text-small font-semibold">{name}</strong>
      <span class="text-caption font-normal text-content-secondary wrap-anywhere">{caption}</span>
    </span>
  {/if}
</span>

<style>
  .mark {
    inline-size: var(--size);
    block-size: var(--size);
  }
  .glyph,
  img {
    inline-size: 68%;
    block-size: 68%;
  }
  .glyph {
    background: currentColor;
    mask-position: center;
    mask-size: contain;
    mask-repeat: no-repeat;
  }
</style>
