<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { onDestroy, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { GeneratedImage } from './progress.ts';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';

  let {
    chat,
    images,
    attached = false
  }: { chat: string; images: GeneratedImage[]; attached?: boolean } = $props();
  const tabs = getPreviewTabs();
  const missing = new SvelteSet<string>();
  const actual = new SvelteSet<string>();
  onDestroy(() =>
    untrack(() => {
      for (const image of images) tabs?.close(image.id);
    })
  );
</script>

{#snippet unavailable()}
  <p
    class="flex min-h-32 items-center justify-center gap-2 p-4 text-small text-content-muted"
    role="status"
  >
    <Icon name="image" size={18} />This image is no longer on this {platform.words.computer}.
  </p>
{/snippet}

<div class={attached ? 'max-w-full' : '@container'}>
  <div
    class={attached
      ? 'flex flex-wrap justify-end gap-2'
      : 'grid gap-3 ' + (images.length > 1 ? '@lg:grid-cols-2' : '')}
  >
    {#each images as image, i (image.id)}
      {@const url =
        '/api/chats/' + encodeURIComponent(chat) + '/media/' + encodeURIComponent(image.id)}
      {@const label = attached
        ? image.alt || 'Attached image'
        : images.length > 1
          ? 'Generated image ' + (i + 1)
          : 'Generated image'}
      {@const size =
        image.width && image.height
          ? image.width + ' × ' + image.height
          : image.mime.slice(6).toUpperCase()}
      {#snippet save()}
        <a
          class="pressable rounded-8 px-2 py-1.5 text-small font-medium text-accent-label hover:bg-surface-card-hover"
          href={url + '?download=1'}
          download
          data-sveltekit-reload
          aria-label={'Save ' + label.toLowerCase()}
        >
          Save
        </a>
      {/snippet}
      {#snippet full(_expanded: boolean)}
        {#if missing.has(image.id)}
          {@render unavailable()}
        {:else}
          <div
            class="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2 text-caption text-content-secondary"
          >
            <span class="me-auto inline-flex items-center gap-2">
              <Icon name="image" size={16} />{size}
            </span>
            <Button
              size="sm"
              variant="quiet"
              onclick={() =>
                actual.has(image.id) ? actual.delete(image.id) : actual.add(image.id)}
              title={actual.has(image.id) ? 'Fit image to tab' : 'Show at actual size'}
            >
              {actual.has(image.id) ? 'Fit' : '100%'}
            </Button>
            {@render save()}
          </div>
          <div class="flex min-h-0 flex-1 overflow-auto bg-surface-inset">
            <img
              src={url}
              alt={image.alt || label}
              class={actual.has(image.id)
                ? 'm-auto w-auto max-w-none shrink-0'
                : 'h-full w-full object-contain'}
              onerror={() => missing.add(image.id)}
            />
          </div>
        {/if}
      {/snippet}
      {@const expand = () =>
        tabs?.show({ id: image.id, name: label, web: false, image: true, body: full })}
      <div
        id={image.id}
        class="min-w-0 overflow-hidden rounded-12 border border-border-subtle bg-surface-card"
      >
        {#if missing.has(image.id)}
          {@render unavailable()}
        {:else}
          <button
            type="button"
            class="block w-full cursor-zoom-in bg-surface-inset focus-visible:outline-offset-[-3px]"
            onclick={expand}
            aria-label={'Open ' + label.toLowerCase()}
          >
            <img
              class={attached
                ? 'object-contain max-w-full ' + (images.length > 1 ? 'size-28' : 'w-56 h-40')
                : 'max-h-[28rem] w-full object-contain'}
              width={image.width}
              height={image.height}
              src={url}
              alt={image.alt || label}
              loading="lazy"
              onerror={() => missing.add(image.id)}
            />
          </button>
          {#if !attached}
            <div
              class="flex flex-wrap items-center gap-1 px-2 py-1.5 text-caption text-content-secondary"
            >
              <span class="me-auto ps-1.5">{size}</span>
              <Button
                size="sm"
                variant="quiet"
                onclick={expand}
                aria-label={'Expand ' + label.toLowerCase()}
              >
                Expand
              </Button>
              {@render save()}
            </div>
          {/if}
        {/if}
      </div>
    {/each}
  </div>
</div>
