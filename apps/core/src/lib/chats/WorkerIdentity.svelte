<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import type { WorkerSpec } from '../permits/types.ts';
  import { AI_NAME } from '../settings/words.ts';
  import { modes, prettyModelLabel } from './models.ts';

  let {
    spec,
    size = 30,
    compact = false,
    iconOnly = false,
    textOnly = false,
    header = false,
    workspace
  }: {
    spec: WorkerSpec;
    size?: number;
    compact?: boolean;
    iconOnly?: boolean;
    textOnly?: boolean;
    header?: boolean;
    workspace?: string;
  } = $props();
  const name = $derived(AI_NAME[spec.provider]);
  const title = $derived(header && spec.model ? prettyModelLabel(spec.model) : name);
  const caption = $derived(
    [
      header && spec.model ? name : spec.model || 'Default model',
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
  title={compact ? undefined : title + ' · ' + caption}
>
  {#if !textOnly}
    <span
      class={[
        'mark inline-grid place-items-center rounded-full border border-border-subtle bg-surface-card text-content-primary shrink-0',
        { compact: compact }
      ]}
      style:--size={size + 'px'}
      aria-hidden="true"
    >
      {#if spec.provider === 'agy'}
        <img alt="" src="/agy-mark.png" />
      {:else if spec.provider === 'acp'}
        <Icon name="plug" size={Math.round(size * 0.68)} />
      {:else}
        <span
          class={['glyph', { claude: spec.provider === 'claude' }]}
          style:mask-image={'url(/' + spec.provider + '-mark.svg)'}
        ></span>
      {/if}
    </span>
  {/if}
  {#if iconOnly}
    <span class="sr-only">{name} · {caption}</span>
  {:else if header}
    <span class="min-w-0">
      <strong class="block truncate text-reading font-semibold text-content-primary">
        {title}
      </strong>
      <span class="block truncate text-caption text-content-secondary">{caption}</span>
    </span>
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
  .mark.compact {
    border: 0;
    background: transparent;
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
  .glyph.claude {
    background: var(--color-provider-claude-mark);
  }
</style>
