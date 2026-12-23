<script lang="ts">
  import '@fontsource-variable/plus-jakarta-sans';
  import '../app.css';
  import { watchAppearance } from '#lib/settings/appearance.svelte.ts';
  import { activityTarget } from '#lib/chats/hud.ts';
  import ModelDownload from '#lib/flow/ModelDownload.svelte';
  import { onMount } from 'svelte';
  import { afterNavigate, goto } from '$app/navigation';
  import { reviewTarget } from '#lib/permits/permits.svelte.ts';
  import { page } from '$app/state';
  import { platform } from '#lib/platform.svelte.ts';
  import { copySelection } from '#lib/ui/copy-selection.ts';
  import { isFileDrag } from '#lib/chats/attachments.ts';
  import { installTitleBar } from '#lib/shell/title-bar.ts';
  import Horizon from '#lib/shell/Horizon.svelte';

  const devProfile = import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV;
  let { children } = $props();
  afterNavigate(({ to }) => {
    const name = to?.url.pathname.split('/')[1];
    const screen =
      name === ''
        ? to?.url.searchParams.has('reveal')
          ? 'reveal'
          : 'onboarding'
        : name &&
            [
              'home',
              'chats',
              'settings',
              'memory',
              'people',
              'list',
              'today',
              'panel',
              'pill'
            ].includes(name)
          ? name
          : 'other';
    void fetch('/api/diagnostics/screen', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ screen })
    }).catch(() => {});
  });

  onMount(watchAppearance);

  onMount(() => {
    const openChat = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const id = typeof detail === 'string' ? detail : detail?.id;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return;
      const target = detail?.target;
      const destination = activityTarget(target);
      if (destination) {
        void goto(destination);
        return;
      }
      void goto('/chats/' + id).then(() => {
        if (typeof target === 'string' && /^(review|permit-[A-Za-z0-9_-]+)$/.test(target)) {
          reviewTarget.current = { id, target };
        }
      });
    };
    window.addEventListener('uuli-open-chat', openChat);
    return () => window.removeEventListener('uuli-open-chat', openChat);
  });

  onMount(() => {
    if (platform.os === 'darwin') return installTitleBar();
  });
  // A file dropped outside a composer must never replace the app with a document.
  function preventFileNavigation(event: DragEvent) {
    if (event.defaultPrevented || !isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  }
</script>

<svelte:window ondragover={preventFileNavigation} ondrop={preventFileNavigation} />
<svelte:document oncopy={copySelection} />

<div class="relative h-full" class:sample-screen={platform.sample && page.url.pathname !== '/'}>
  {#if page.route.id === '/' || page.route.id?.startsWith('/(app)/')}
    <Horizon />
  {/if}
  {@render children()}
  {#if !import.meta.env.DEV && typeof location !== 'undefined' && ['/', '/home'].includes(location.pathname)}
    <ModelDownload />
  {/if}
  {#if platform.sample}
    <div class="dev-flag">Garden club sample · Cleared on close</div>
  {:else if devProfile && page.url.pathname !== '/pill'}
    <div class="dev-flag">
      Uuli Dev · {devProfile === 'fresh'
        ? 'Fresh start'
        : 'Local'}{#if import.meta.env.VITE_UULI_CHECKOUT}
        · {import.meta.env.VITE_UULI_CHECKOUT}{/if}
    </div>
  {/if}
</div>

<style>
  .sample-screen {
    /* Reserve space so the sample label never covers navigation or search. */
    padding-block-start: 1.3125rem;
  }
  .sample-screen .dev-flag {
    max-inline-size: calc(100vw - 1rem);
  }

  .dev-flag {
    position: fixed;
    z-index: 9999;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    background: var(--color-dev-profile);
    color: #082720;
    border-radius: 0 0 9px 9px;
    padding: 3px 12px 4px;
    font: 750 11px/14px system-ui;
    max-inline-size: 50vw;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    pointer-events: none;
  }
  :global(.setup:has(.setup-progress)) ~ .dev-flag {
    inset-inline-start: auto;
    inset-inline-end: 1rem;
    transform: none;
    transform-origin: 100% 0;
    scale: var(--title-scale, 1);
  }
</style>
