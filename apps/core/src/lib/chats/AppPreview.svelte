<script lang="ts">
  import { send } from '#lib/api.ts';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { localPreviewUrl } from './development.ts';
  import type { AppView } from './app-preview.ts';
  import { placePreview } from './web-preview.ts';

  let { app }: { app: AppView } = $props();
  let surface = $state<HTMLDivElement>();
  let reload = $state(0);
  let phase = $state<'loading' | 'ready' | 'static' | 'stopped'>('loading');
  let url = $state('');
  const address = $derived(url ? new URL(url) : null);
  // Keep ephemeral static preview paths out of the toolbar.
  const label = $derived(
    address
      ? address.host + ('line' in app.target || address.pathname === '/' ? '' : address.pathname)
      : ''
  );
  const action =
    'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-8 px-2 h-8 font-medium text-content-secondary hover:text-content-primary hover:bg-surface-card-hover';

  $effect(() => {
    const node = surface;
    if (!node) return;
    reload;
    const endpoint = '/api/chats/' + encodeURIComponent(app.parent) + '/preview';
    const target = app.target;
    const controller = new AbortController();
    const { signal } = controller;
    let release: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    phase = 'loading';
    url = '';
    const current = async (check: boolean) => {
      const response = await send<{ url: string; ticket?: string }>(
        endpoint,
        'POST',
        { target, check },
        undefined,
        signal
      );
      const parsed = new URL(response.url);
      if (localPreviewUrl(Number(parsed.port), response.url) !== response.url) throw Error();
      return response;
    };
    function unavailable() {
      if (signal.aborted) return;
      release?.();
      clearTimeout(timeout);
      clearTimeout(timer);
      phase = 'stopped';
      url = '';
    }
    async function watch() {
      if (signal.aborted) return;
      try {
        if (!document.hidden && (await current(true)).url !== url) return unavailable();
        if (!signal.aborted) timer = setTimeout(watch, 5000);
      } catch {
        unavailable();
      }
    }
    void current(false)
      .then((response) => {
        if (signal.aborted) return;
        url = response.url;
        timer = setTimeout(watch, 5000);
        if (!response.ticket) {
          phase = 'static';
          return;
        }
        timeout = setTimeout(() => {
          release?.();
          phase = 'static';
        }, 18000);
        release = placePreview(
          { ticket: response.ticket },
          () => node,
          () => true,
          () => false,
          () => {},
          (next) => {
            if (signal.aborted) return;
            if (next !== 'loading') clearTimeout(timeout);
            phase = next;
          }
        );
      })
      .catch(unavailable);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(timeout);
      release?.();
    };
  });
</script>

<section
  class="absolute inset-0 z-10 flex min-w-0 flex-col overflow-hidden bg-surface-page @container"
  aria-label="App preview"
>
  <div class="flex shrink-0 items-center gap-1 border-b border-border-subtle px-2 py-1 text-small">
    <button
      type="button"
      class={action}
      aria-label="Reload app preview"
      title="Reload app preview"
      onclick={() => reload++}
    >
      <Icon name="refresh" size={16} />
    </button>
    <div class="flex min-w-0 flex-1 items-center gap-2 text-content-secondary ps-1">
      {#if phase === 'loading'}<ActivitySpinner />{:else if phase === 'ready'}
        <span class="size-2 rounded-full shrink-0 bg-status-success" role="img" aria-label="Live"
        ></span>
      {:else}<Icon name="globe" size={15} />{/if}
      <span class="truncate text-caption tabular-nums" title={label}>{label || app.name}</span>
    </div>
    {#if url}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        class="{action} text-accent-label"
        aria-label="Open in browser"
        title="Open in browser"
      >
        <Icon name="external" size={15} /><span class="hidden @min-[385px]:inline">
          Open in browser
        </span>
      </a>
    {/if}
  </div>
  <div bind:this={surface} class="relative min-h-0 flex-1" data-height="0" data-width="0">
    {#if phase !== 'ready'}
      <div role="status" class="absolute inset-0 overflow-auto grid place-items-center p-4">
        <div
          class="flex flex-col gap-3 items-center max-w-80 text-center text-small text-content-secondary"
        >
          {#if phase === 'loading'}
            <span>Opening {app.name}…</span>
          {:else}
            <Icon name="globe" size={26} />
            <strong class="font-display text-heading text-content-primary">
              {phase === 'stopped' ? 'Preview unavailable' : 'Couldn’t display this app here'}
            </strong>
            <p>
              {phase === 'stopped'
                ? 'The server may have stopped or changed. Check the preview in chat.'
                : 'Reload the preview or open the app in your browser.'}
            </p>
            <button
              type="button"
              class="{action} bg-accent-surface text-accent-label"
              onclick={() => reload++}
            >
              Try again
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</section>
