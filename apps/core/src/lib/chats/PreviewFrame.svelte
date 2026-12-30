<script lang="ts">
  import type { Snippet } from 'svelte';
  import { previewSizes, staticPreviewFocus } from './web-preview.ts';
  let {
    surface = $bindable(),
    width,
    actual,
    scale = $bindable(1),
    html,
    name,
    children
  }: {
    surface?: HTMLElement;
    width: number;
    actual: boolean;
    scale?: number;
    html?: string;
    name: string;
    children?: Snippet;
  } = $props();
  let available = $state(0),
    availableHeight = $state(0);
  const height = $derived(previewSizes.find(([, px]) => px === width)?.[2] ?? 0);
  $effect.pre(() => {
    scale =
      width && height && !actual && available && availableHeight
        ? Math.min(1, available / width, availableHeight / height)
        : 1;
  });
</script>

<div
  class="flex min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-inset"
  bind:clientWidth={available}
  bind:clientHeight={availableHeight}
>
  <div
    bind:this={surface}
    class="relative m-auto grid shrink-0 place-items-center overflow-hidden bg-surface-card"
    data-width={width}
    data-height={height}
    style:inline-size={width ? width * scale + 'px' : '100%'}
    style:block-size={height ? height * scale + 'px' : '100%'}
  >
    {#if html}
      <iframe
        {@attach staticPreviewFocus}
        title={'Preview of ' + name}
        sandbox=""
        referrerpolicy="no-referrer"
        srcdoc={html}
        class="absolute inset-0 block border-0 origin-top-left"
        style:inline-size={width ? width + 'px' : '100%'}
        style:block-size={height ? height + 'px' : '100%'}
        style:transform={'scale(' + scale + ')'}
      ></iframe>
    {:else}
      {@render children?.()}
    {/if}
  </div>
</div>
