<script lang="ts">
  import type { Artifact } from '@uuli/remote-protocol';
  import { livePreview } from './artifact-client.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { drawingPng } from './drawing.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import type { WorkItem } from './work.svelte.ts';
  import { onMount, onDestroy, untrack } from 'svelte';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import { placePreview } from './web-preview.ts';

  let {
    setId,
    itemId,
    name,
    media,
    drawing,
    result,
    compact = false,
    live,
    documentSource
  }: {
    documentSource?: string;
    drawing?: string;
    compact?: boolean;
    live?: Artifact;
    result?: { parent: string; line: string };
    setId: string;
    itemId: string;
    name: string;
    media: NonNullable<WorkItem['media']>;
  } = $props();
  let root: HTMLDivElement;
  const tabs = getPreviewTabs();
  const key = $props.id();
  let inlineHost = $state<HTMLElement>();
  let expandedHost = $state<HTMLElement>();
  let original = $state('');
  let mode = $state<'loading' | 'ready' | 'static'>('loading');
  let still = $state('');
  let restart = $state(0);
  const widths = [
    ['Mobile', 390],
    ['Tablet', 820],
    ['Desktop', 1280],
    ['Full', 0]
  ] as const;
  let width = $state<number>(1280);
  let cardWidth = $state<number>(1280);
  onDestroy(() => untrack(() => tabs?.close(key)));
  let syncProblem = $state(false);
  const liveId = $derived(live?.id);
  $effect(() => {
    restart;
    const text = original;
    if (!text) return;
    const id = liveId;
    const item = untrack(() => live);
    mode = 'loading';
    still = '';
    syncProblem = false;
    let disposed = false,
      stop: (() => void) | undefined;
    function show(source: string, tick?: Awaited<ReturnType<typeof livePreview>>['tick']) {
      if (disposed) return;
      stop = placePreview(
        source,
        () => (tabs?.active === key ? expandedHost : inlineHost),
        () => !!tabs?.tabs.some((t) => t.id === key),
        () => !!tabs?.answering,
        (url) => (still = url),
        (s) => (mode = s),
        tick
          ? async (exchange) => {
              try {
                await tick(exchange);
                if (!disposed) syncProblem = false;
              } catch {
                if (!disposed) syncProblem = true;
              }
            }
          : undefined
      );
    }
    if (id && item) {
      void livePreview(item)
        .then(({ source, tick }) => show(source, tick))
        .catch(() => {
          if (!disposed) {
            syncProblem = true;
            mode = 'static';
          }
        });
    } else show(text);
    return () => {
      disposed = true;
      stop?.();
    };
  });
  let visible = $state(false);
  let url = $state('');
  let html = $state('');
  let page = $state(1);
  let pages = $state(1);
  let zoom = $state(100);
  let failed = $state(false);
  let retry = $state(0);

  const revision = $derived(media.revision);
  const player = $derived(media.type === 'audio' || media.type === 'video');
  const label = $derived(
    media.type === 'video'
      ? 'Video'
      : media.type === 'pdf'
        ? 'PDF'
        : media.type === 'html'
          ? 'Web page'
          : media.type === 'audio'
            ? 'Audio'
            : 'Image'
  );

  // Parse into an inert template. Keep static drawings, styles and embedded pictures only.
  function staticPage(source: string) {
    const t = document.createElement('template');
    t.innerHTML = source;
    for (const el of t.content.querySelectorAll(
      'script,base,link,meta,iframe,frame,object,embed,template,audio,video,source,track,portal,noscript,foreignObject,animate,animateMotion,animateTransform,set,form,input,textarea,select'
    ))
      el.remove();
    for (const el of t.content.querySelectorAll('*')) {
      for (const a of [...el.attributes]) {
        if (
          /^on|^(srcdoc|action|formaction|ping|target|download|autofocus|contenteditable|srcset|poster|background|manifest)$/i.test(
            a.name
          )
        )
          el.removeAttribute(a.name);
        if (
          /^(src|href|xlink:href)$/i.test(a.name) &&
          !(
            (el.localName === 'img' || el.localName === 'image') &&
            /^data:image\/(png|gif|jpeg|webp);base64,/i.test(a.value)
          ) &&
          !(el.localName === 'use' && a.value.startsWith('#'))
        )
          el.removeAttribute(a.name);
      }
    }
    return (
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light}</style>` +
      t.innerHTML
    );
  }

  onMount(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          visible = true;
          observer.disconnect();
        }
      },
      { rootMargin: '350px' }
    );
    observer.observe(root);
    return () => observer.disconnect();
  });

  // Progress updates replace the card objects. Only a changed URL or an explicit
  // retry should release the current preview and reset its player.
  const request = $derived(
    '/api/changes/' +
      encodeURIComponent(setId) +
      '?' +
      new URLSearchParams({ ...result, media: itemId, v: revision, page: String(page) })
  );

  $effect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const source = request;
    const svg = drawing;
    const documentText = documentSource;
    let local = '';
    retry;
    url = '';
    html = '';
    original = '';
    failed = false;
    void (async () => {
      try {
        if (documentText !== undefined) {
          if (media.type !== 'html') throw Error();
          html = staticPage(documentText);
          original = documentText;
          return;
        }
        const result =
          svg === undefined
            ? await fetch(source, { signal: controller.signal, cache: 'no-store' })
            : undefined;
        if (result && !result.ok) throw Error();
        const blob =
          svg !== undefined
            ? await drawingPng(svg)
            : result!.headers.get('content-type')?.startsWith('text/plain') &&
                media.type === 'image'
              ? await drawingPng(await result!.text())
              : await result!.blob();
        if (controller.signal.aborted) return;
        if (media.type === 'html') {
          const text = await blob.text();
          if (!controller.signal.aborted) {
            original = text;
            html = staticPage(text);
          }
        } else {
          pages = Number(result?.headers.get('x-page-count')) || 1;
          local = URL.createObjectURL(blob);
          url = local;
        }
      } catch {
        if (!controller.signal.aborted) failed = true;
      }
    })();
    return () => {
      controller.abort();
      if (local) URL.revokeObjectURL(local);
    };
  });
</script>

{#snippet content(large: boolean)}
  <div
    class="bg-surface-page min-w-0 overflow-hidden {large
      ? 'flex h-full flex-col'
      : 'rounded-10 border border-border-subtle'}"
  >
    {#if !player || large}
      <div class="flex flex-wrap items-center gap-2 border-b border-border-subtle px-3 py-1.5">
        <span class="text-caption text-content-secondary me-auto">
          {media.type === 'html'
            ? syncProblem
              ? 'Sync paused · Retry or reopen'
              : mode === 'ready'
                ? liveId
                  ? 'Live · My Artifacts'
                  : 'Interactive · Offline'
                : mode === 'loading'
                  ? 'Loading preview…'
                  : 'Static preview · Scripts off'
            : drawing
              ? 'SVG drawing'
              : label}
        </span>
        {#if pages > 1}
          <Button size="sm" variant="quiet" disabled={page <= 1} onclick={() => page--}>
            Previous
          </Button>
          <span aria-live="polite" class="text-caption">{page} of {pages}</span>
          <Button size="sm" variant="quiet" disabled={page >= pages} onclick={() => page++}>
            Next
          </Button>
        {/if}
        {#if original}
          {@const refresh = mode === 'static' ? 'Retry interactive preview' : 'Refresh preview'}
          {#if large}
            <button
              type="button"
              class="pressable grid size-8 shrink-0 place-items-center rounded-8 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary disabled:opacity-50"
              title={refresh}
              aria-label={refresh}
              disabled={mode === 'loading'}
              onclick={() => restart++}
            >
              <Icon name="refresh" size={18} />
            </button>
          {/if}
          {#if mode !== 'static'}
            <div
              role="group"
              aria-label="Preview width"
              class="flex flex-wrap items-center gap-0.5 rounded-8 bg-surface-inset p-0.5"
            >
              {#each widths as [title, px]}
                <button
                  type="button"
                  aria-pressed={(large ? width : cardWidth) === px}
                  class="pressable text-caption rounded-6 px-2 py-1 {(large ? width : cardWidth) ===
                  px
                    ? 'bg-surface-card text-accent-label font-semibold shadow-sm'
                    : 'text-content-secondary'}"
                  title={large && px === 390
                    ? '390 × 844 CSS pixels'
                    : px
                      ? px + ' CSS pixels'
                      : 'Use the full tab width'}
                  onclick={() => {
                    if (large) width = px;
                    else cardWidth = px;
                  }}
                >
                  {title}
                </button>
              {/each}
            </div>
          {/if}
          {#if !large}
            <Button size="sm" variant="quiet" onclick={() => restart++}>
              {mode === 'static' ? 'Retry interactive preview' : 'Restart'}
            </Button>
          {/if}
        {/if}
        {#if large}
          {#if media.type !== 'html' && !player}
            <Button
              variant="quiet"
              size="sm"
              disabled={zoom <= 50}
              onclick={() => (zoom -= 25)}
              aria-label="Zoom out"
            >
              −
            </Button>
            <span class="text-caption">{zoom}%</span>
            <Button
              variant="quiet"
              size="sm"
              disabled={zoom >= 300}
              onclick={() => (zoom += 25)}
              aria-label="Zoom in"
            >
              +
            </Button>
          {/if}
        {:else if tabs}
          <Button
            variant="secondary"
            size="sm"
            onclick={() => {
              zoom = 100;
              tabs?.show({ id: key, name, web: media.type === 'html', body: content });
            }}
          >
            Expand
          </Button>
        {/if}
      </div>
    {/if}
    {#if failed}
      <p class="text-small text-content-secondary p-3">
        {media.type === 'video'
          ? `This video could not play here. Try opening it on your ${platform.words.computer}.`
          : 'Preview unavailable.'}
        <Button size="sm" variant="secondary" onclick={() => retry++}>Try again</Button>
      </p>
    {:else if html}
      {#snippet pane()}
        {#if mode === 'static'}
          <iframe
            title={'Preview of ' + name}
            sandbox=""
            referrerpolicy="no-referrer"
            srcdoc={large
              ? html
              : html +
                '<style>*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}</style>'}
            class="block size-full border-0"
          ></iframe>
        {:else if mode === 'loading'}<span class="text-small text-content-muted">
            Preparing interactive preview…
          </span>{/if}
      {/snippet}
      {#if large}
        <div
          bind:this={expandedHost}
          data-height={width === 390 ? 844 : 0}
          data-width={width}
          class="grid min-h-0 flex-1 place-items-center"
        >
          {@render pane()}
        </div>
      {:else}
        <div
          bind:this={inlineHost}
          data-width={cardWidth}
          class="relative grid aspect-[16/10] w-full place-items-center overflow-hidden"
          class:compact
        >
          {#if still && mode !== 'static'}
            <img class="pointer-events-none absolute inset-0 size-full" alt="" src={still} />
          {:else}
            {@render pane()}
          {/if}
        </div>
      {/if}
    {:else if url && media.type === 'video'}
      <!-- svelte-ignore a11y_media_has_caption (This local file may have no caption track.) -->
      <video
        aria-label={'Play ' + name}
        class="block max-h-[65vh] w-full object-contain"
        class:compact={compact && !large}
        controls
        playsinline
        preload="metadata"
        src={url}
        onerror={() => (failed = true)}
      ></video>
    {:else if url && media.type === 'audio'}
      <audio
        aria-label={'Play ' + name}
        class="block w-full"
        controls
        preload="metadata"
        src={url}
        onerror={() => (failed = true)}
      ></audio>
    {:else if url}
      <div
        class="overflow-auto {large
          ? 'min-h-0 flex-1'
          : 'max-h-96 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'}"
      >
        <img
          class="mx-auto block {large ? 'max-w-none' : 'max-h-96 max-w-full object-contain'}"
          class:compact={compact && !large}
          style:inline-size={large ? zoom + '%' : undefined}
          src={url}
          alt={media.type === 'pdf' ? name + ', page ' + page : name}
          onerror={() => (failed = true)}
        />
      </div>
    {:else}
      <div
        role="status"
        class="text-caption text-content-muted p-3 {media.type === 'audio' ? '' : 'min-h-40'}"
      >
        Loading {label.toLowerCase()} preview…
      </div>
    {/if}
  </div>
{/snippet}

<div id={key} bind:this={root} class="w-full min-w-0">
  {@render content(false)}
  {#if player && url && tabs}
    <Button
      size="sm"
      variant="quiet"
      onclick={() => tabs?.show({ id: key, name, web: media.type === 'html', body: content })}
    >
      Expand
    </Button>
  {/if}
</div>

<style>
  /* Leave room for the card title and actions above the chat composer. The full
     preview still owns its tab and the native view tracks the actual card bounds. */
  .compact {
    max-block-size: clamp(9rem, calc(100dvh - 40rem), min(30dvh, 22rem));
  }
</style>
