<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import type { WorkItem } from './work.svelte.ts';
  import { onMount } from 'svelte';

  let {
    setId,
    itemId,
    name,
    media
  }: { setId: string; itemId: string; name: string; media: NonNullable<WorkItem['media']> } =
    $props();
  let root: HTMLDivElement;
  let modal = $state<HTMLDialogElement>();
  let visible = $state(false);
  let url = $state('');
  let html = $state('');
  let page = $state(1);
  let pages = $state(1);
  let zoom = $state(100);
  let failed = $state(false);
  let retry = $state(0);
  let expanded = $state(false);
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

  $effect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const request =
      '/api/changes/' +
      encodeURIComponent(setId) +
      '?' +
      new URLSearchParams({ media: itemId, v: revision, page: String(page) });
    let local = '';
    retry;
    url = '';
    html = '';
    failed = false;
    void (async () => {
      try {
        const result = await fetch(request, { signal: controller.signal, cache: 'no-store' });
        if (!result.ok) throw Error();
        const blob = await result.blob();
        if (controller.signal.aborted) return;
        if (media.type === 'html') {
          const text = await blob.text();
          if (!controller.signal.aborted) html = staticPage(text);
        } else {
          pages = Number(result.headers.get('x-page-count')) || 1;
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
  <div class="bg-surface-page min-w-0 overflow-hidden rounded-10 border border-border-subtle">
    {#if !player}
      <div class="flex flex-wrap items-center gap-2 border-b border-border-subtle px-3 py-1.5">
        <span class="text-caption text-content-secondary me-auto">
          {media.type === 'html' ? 'Web preview · Scripts off' : label}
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
        {#if large}
          {#if media.type !== 'html'}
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
          <Button variant="secondary" size="sm" onclick={() => modal?.close()}>Close</Button>
        {:else}
          <Button
            variant="secondary"
            size="sm"
            onclick={() => {
              zoom = 100;
              expanded = true;
              modal?.showModal();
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
          ? 'This video could not play here. Try opening the file on your Mac.'
          : 'Preview unavailable.'}
        <Button size="sm" variant="secondary" onclick={() => retry++}>Try again</Button>
      </p>
    {:else if html}
      <iframe
        title={'Preview of ' + name}
        sandbox=""
        referrerpolicy="no-referrer"
        srcdoc={html}
        class="block w-full border-0 {large ? 'h-[73vh]' : 'h-80'}"
      ></iframe>
    {:else if url && media.type === 'video'}
      <!-- svelte-ignore a11y_media_has_caption (This local file may have no caption track.) -->
      <video
        aria-label={'Play ' + name}
        class="block max-h-[65vh] w-full object-contain"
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
      <div class="overflow-auto {large ? 'max-h-[73vh]' : 'max-h-96'}">
        <img
          class="mx-auto block {large ? 'max-w-none' : 'max-h-96 max-w-full object-contain'}"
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

<div bind:this={root} class="w-full min-w-0">
  {@render content(false)}
  {#if !player}
    <dialog
      bind:this={modal}
      aria-label={name}
      class="bg-surface-card text-content-primary m-auto w-[92vw] max-w-5xl rounded-12 border border-border-control p-3 shadow-xl backdrop:bg-surface-window/80"
      onclose={() => (expanded = false)}
    >
      <h3 class="text-small mb-2 truncate font-semibold">{name}</h3>
      {#if expanded}{@render content(true)}{/if}
    </dialog>
  {/if}
</div>
