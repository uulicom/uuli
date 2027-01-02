<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { platform } from '#lib/platform.svelte.ts';
  import { onDestroy, untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';

  import Icon from '../ui/Icon.svelte';
  import type { GeneratedImage } from './progress.ts';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';

  let {
    chat,
    images,
    attached = false
  }: { chat: string; images: GeneratedImage[]; attached?: boolean } = $props();
  const tabs = getPreviewTabs();
  const positions = new SvelteMap<string, number>();
  import { retryImage } from './image-recovery.ts';
  const unconfirmed = new SvelteSet<string>();
  function monitor(node: HTMLImageElement, params: { image: GeneratedImage; url: string }) {
    const controller = new AbortController();
    const { signal } = controller;
    const { image, url } = params;
    const fail = () => missing.add(image.id);
    if (!image.delivery) {
      node.addEventListener('error', fail, { signal });
      if (node.complete && !node.naturalWidth) fail();
    } else {
      let tries = 0;
      void retryImage(async () => {
        if (tries++) node.src = url + '?retry=' + tries;
        await node.decode();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
        return node.isConnected && !!node.naturalWidth && !!node.clientWidth && !!node.clientHeight;
      }, signal).then(async (ok) => {
        if (signal.aborted) return;

        if (image.delivery === 'rendered') {
          if (!ok) fail();
          return;
        }
        const confirmed = await retryImage(
          async () =>
            (
              await fetch(url, {
                method: 'POST',
                headers: { 'x-uuli-image': ok ? 'rendered' : 'failed' },
                keepalive: true,
                signal: AbortSignal.timeout(5000)
              })
            ).ok,
          signal
        );
        if (signal.aborted) return;
        if (!confirmed) unconfirmed.add(image.id);
        else unconfirmed.delete(image.id);
        if (!ok) fail();
      });
    }
    return {
      destroy() {
        controller.abort();
      }
    };
  }
  const missing = new SvelteSet<string>();
  import PreviewMedia from './PreviewMedia.svelte';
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
      : 'grid items-start gap-3 ' + (images.length > 1 ? '@lg:grid-cols-2' : '')}
  >
    {#each images as image, i (image.id)}
      {const url = $derived(
        '/api/chats/' + encodeURIComponent(chat) + '/media/' + encodeURIComponent(image.id)
      )}
      {const label = $derived(
        attached
          ? image.alt || 'Attached image'
          : image.alt || (images.length > 1 ? 'Generated image ' + (i + 1) : 'Generated image')
      )}
      {const size = $derived(
        image.width && image.height
          ? image.width + ' × ' + image.height
          : image.mime.slice(6).toUpperCase()
      )}
      {const portrait = $derived(!!image.width && !!image.height && image.height > image.width)}
      {const viewport = $derived(label.match(/^Local preview · (desktop|mobile|tablet)$/)?.[1])}
      {const caption = $derived(
        viewport
          ? viewport.charAt(0).toUpperCase() + viewport.slice(1)
          : label.startsWith('Local preview · ')
            ? 'Preview'
            : label
      )}
      {#snippet save()}
        <a
          class="pressable grid size-8 shrink-0 place-items-center rounded-8 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary"
          title="Save image"
          href={url + '?download=1'}
          download
          data-sveltekit-reload
          aria-label={'Save ' + label.toLowerCase()}
        >
          <Icon name="download" size={16} />
        </a>
      {/snippet}
      {#snippet full(_expanded: boolean)}
        {#if missing.has(image.id)}
          {@render unavailable()}
        {:else}
          <PreviewMedia
            {url}
            name={image.alt || label}
            actions={save}
            onerror={() => missing.add(image.id)}
          />
        {/if}
      {/snippet}
      {const expand = $derived(() =>
        tabs?.show({ id: image.id, name: label, web: false, image: true, body: full })
      )}
      {const split = $derived(
        !attached &&
          portrait &&
          label.startsWith('Local preview · ') &&
          image.height! / image.width! < 3
      )}
      <div
        id={image.id}
        class={attached
          ? 'overflow-hidden rounded-12 border border-border-subtle bg-surface-card'
          : 'plate min-w-0'}
      >
        {#if missing.has(image.id)}
          {@render unavailable()}
        {:else}
          <div
            class={{ stage: !attached, 'bg-image-horizon': !attached, split: split }}
            style:--detail={split ? (positions.get(image.id) ?? 0) + '%' : undefined}
          >
            {#if split}
              <div class="overview" style:aspect-ratio={image.width + ' / ' + image.height}>
                <img
                  src={url}
                  alt=""
                  width={image.width}
                  height={image.height}
                  loading="lazy"
                  class="block w-full"
                />
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={positions.get(image.id) ?? 0}
                  aria-label={'Move magnified area of ' + label}
                  title="Drag to inspect"
                  oninput={(event) => positions.set(image.id, event.currentTarget.valueAsNumber)}
                />
                <span class="frame" aria-hidden="true"></span>
              </div>
            {/if}
            <button
              type="button"
              class={[
                'block cursor-zoom-in focus-visible:outline-offset-[-3px]',
                { print: !attached, portrait: !attached && portrait }
              ]}
              style:--limit={image.width && image.height
                ? ((portrait ? 36 : 32) * image.width) / image.height + 'rem'
                : undefined}
              onclick={expand}
              aria-label={'Open ' + label.toLowerCase()}
            >
              <img
                class={attached
                  ? 'object-contain max-w-full ' + (images.length > 1 ? 'size-28' : 'w-56 h-40')
                  : 'w-full h-auto'}
                width={image.width}
                height={image.height}
                src={url}
                alt={label}
                loading={image.delivery ? 'eager' : 'lazy'}
                {@attach fromAction(monitor, () => ({ image, url }))}
              />
            </button>
          </div>
          {#if !attached}
            <div class="flex items-center gap-1 pt-1 ps-1 text-caption text-content-secondary">
              <span class="truncate font-medium text-content-primary" title={label}>{caption}</span>
              <span class="ms-1 me-auto truncate tabular-nums text-content-muted">{size}</span>
              {#if split}<span class="hint me-auto text-content-muted">
                  Drag the frame to inspect
                </span>{/if}
              {@render save()}
              <button
                type="button"
                class="pressable flex h-8 shrink-0 items-center gap-1.5 rounded-8 px-2 font-medium hover:bg-surface-card-hover hover:text-content-primary"
                title="Expand image"
                aria-label={'Expand ' + label.toLowerCase()}
                onclick={expand}
              >
                <Icon name="dock-full" size={15} />
                <span class="expand-label">Expand</span>
              </button>
            </div>
          {/if}
        {/if}
        {#if unconfirmed.has(image.id)}
          <p role="status" class="text-caption text-content-secondary">
            Uuli couldn’t send the display status. Reopen this chat to retry.
          </p>
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .plate {
    container-type: inline-size;
  }
  .stage {
    display: grid;
    justify-items: center;
    padding: clamp(8px, 2.4cqi, 20px);
    border-radius: 18px;
    overflow: hidden;
    box-shadow: inset 0 0 0 1px var(--color-border-subtle);
  }
  .print {
    inline-size: min(100%, var(--limit, 100%));
    overflow: hidden;
    border-radius: 9px;
    box-shadow:
      0 0 0 1px var(--color-border-control),
      var(--shadow-3);
  }
  .portrait {
    max-inline-size: 18rem;
    border-radius: 14px;
  }
  @container (min-width: 30rem) {
    .split {
      grid-template-columns: min(29cqi, 13rem) min(58cqi, 26rem);
      justify-content: center;
      gap: 3cqi;
      padding: 4cqi;
    }
    .split .print {
      inline-size: 100%;
      max-inline-size: none;
      position: relative;
    }
    .split .print img {
      position: absolute;
      inset: 0;
      block-size: 100%;
      object-fit: cover;
      object-position: center var(--detail, 0%);
    }
  }
  @container (width < 18rem) {
    .expand-label {
      display: none;
    }
  }

  .hint,
  .overview {
    display: none;
  }
  @container (min-width: 30rem) {
    .hint {
      display: block;
    }
    .overview {
      display: block;
      position: relative;
      inline-size: 100%;
      border-radius: 10px;
      overflow: hidden;
      box-shadow: var(--shadow-2);
    }
  }
  input {
    position: absolute;
    inset: 0;
    appearance: none;
    writing-mode: vertical-lr;
    direction: ltr;
    inline-size: 100%;
    block-size: 100%;
    margin: 0;
    opacity: 0;
    cursor: ns-resize;
  }
  /* The detail is twice as wide, so its frame covers half the height. */
  input::-webkit-slider-thumb {
    appearance: none;
    inline-size: 50%;
    block-size: 100%;
  }
  /* WebKit can collapse a vertical slider thumb to a thin line. Draw the frame separately. */
  .frame {
    pointer-events: none;
    position: absolute;
    inset-inline: 0;
    inset-block-start: 0;
    block-size: 50%;
    transform: translateY(var(--detail));
    border: 2px solid var(--color-accent-label);
    border-radius: 10px;
    box-shadow: 0 0 0 100vmax color-mix(in srgb, var(--color-ink-900) 52%, transparent);
  }
  input:focus-visible + .frame {
    outline: 2px solid var(--color-focus-ring);
    outline-offset: -5px;
  }
</style>
