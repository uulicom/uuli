<script lang="ts">
  import { watchSpelling } from '#lib/settings/spelling.svelte.ts';
  import { activityDay } from '#lib/activity-day.ts';
  import { send } from '#lib/api.ts';
  import '@fontsource-variable/plus-jakarta-sans';
  import '../app.css';
  import { watchAppearance } from '#lib/settings/appearance.svelte.ts';
  import { activityTarget } from '#lib/chats/hud.ts';
  import QuitReview from '#lib/shell/QuitReview.svelte';
  import ModelDownload from '#lib/flow/ModelDownload.svelte';
  import { onMount, tick } from 'svelte';
  import { afterNavigate, goto } from '$app/navigation';
  import { reviewTarget } from '#lib/permits/permits.svelte.ts';
  import { page } from '$app/state';
  import { platform } from '#lib/platform.svelte.ts';
  import { copySelection } from '#lib/ui/copy-selection.ts';
  import { isFileDrag } from '#lib/chats/attachments.ts';
  import { installTitleBar } from '#lib/shell/title-bar.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Horizon from '#lib/shell/Horizon.svelte';

  onMount(() => {
    let checked = '';
    function active(event: Event) {
      if (
        !event.isTrusted ||
        document.visibilityState !== 'visible' ||
        !document.hasFocus() ||
        platform.sample
      )
        return;
      // Fast request throttle only. The server owns the reporting date.
      const day = activityDay();
      if (day === checked) return;
      checked = day;
      void send<{ counted: boolean }>('/api/telemetry', 'POST', { foreground: true })
        .then(({ counted }) => {
          if (counted) window.dispatchEvent(new Event('daily-counted'));
        })
        .catch(reset);
    }
    function reset() {
      checked = '';
    }
    window.addEventListener('daily-choice', reset);
    window.addEventListener('pointerdown', active, true);
    window.addEventListener('keydown', active, true);
    return () => {
      window.removeEventListener('daily-choice', reset);
      window.removeEventListener('pointerdown', active, true);
      window.removeEventListener('keydown', active, true);
    };
  });

  const devProfile = import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV;
  let build = $state('');
  let buildId = $state('');
  let copyState = $state<'copy' | 'check' | 'alert'>('copy');
  let resetCopy: ReturnType<typeof setTimeout> | undefined;
  async function copyBuild() {
    const id = buildId;
    try {
      await navigator.clipboard.writeText(id);
      if (id !== buildId) return;
      copyState = 'check';
    } catch {
      if (id !== buildId) return;
      copyState = 'alert';
    }
    clearTimeout(resetCopy);
    resetCopy = setTimeout(() => (copyState = 'copy'), 2000);
  }
  let flag: HTMLDivElement | undefined = $state();
  onMount(() => {
    if (
      !import.meta.env.DEV ||
      devProfile !== 'daily' ||
      ['/pill', '/panel', '/hud'].includes(location.pathname)
    )
      return;
    const url = '/api/health?dev-build';
    async function confirmBuild() {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) return;
      const { id, label, nonce, sidebar } = await response.json();
      if (sidebar && location.pathname === '/' && !location.search) await goto('/home');
      if (buildId !== id) copyState = 'copy';
      buildId = id;
      build = label;
      await tick();
      // WebKitGTK mounts the hidden view before its first allocation.
      if (sidebar) {
        if (innerWidth < 640) return;
        await document.fonts.ready;
      }
      // The badge lives outside the route and can render over a Kit error.
      // Let the first resize settle and wait for the actual onboarding UI.
      // The launcher sends another probe while the page is still loading.
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (
        page.error ||
        page.status >= 400 ||
        (page.url.pathname === '/' && !document.querySelector('[data-dev-onboarding-ready]'))
      )
        return;
      if (flag?.isConnected && flag.textContent?.includes(label) && flag.offsetWidth) {
        const mid = (selector: string) => {
          const rect = document.querySelector(selector)?.getBoundingClientRect();
          return rect ? Math.round(rect.top + rect.height / 2) : NaN;
        };
        const first = mid('.rail [aria-label="Uuli, home"]') - mid('#sidebar [aria-keyshortcuts]');
        const second =
          mid('.rail a.shortcut[href="/home"]') - mid('#sidebar [aria-label="Sidebar view"]');
        if (sidebar && (!Number.isFinite(first + second) || innerWidth < 640)) return;
        await fetch(url, {
          method: 'POST',
          headers: {
            'x-uuli-rendered': nonce,
            'x-uuli-layout': 'rail ' + first + ',' + second + ' at ' + innerWidth
          }
        });
      }
    }
    const check = () => void confirmBuild().catch(() => {});
    check();
    import.meta.hot?.on('uuli:build', check);
    return () => {
      clearTimeout(resetCopy);
      import.meta.hot?.off('uuli:build', check);
    };
  });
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
  onMount(watchSpelling);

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
<QuitReview />

<div class={['relative h-full', { 'sample-screen': platform.sample && page.url.pathname !== '/' }]}>
  {#if page.route.id === '/' || page.route.id?.startsWith('/(app)/')}
    <Horizon />
  {/if}
  {@render children()}
  {#if !import.meta.env.DEV && typeof location !== 'undefined' && ['/', '/home'].includes(location.pathname)}
    <ModelDownload />
  {/if}
  {#if platform.sample}
    <div class="dev-flag">Garden club sample · Cleared on close</div>
  {:else if devProfile && !['/pill', '/hud'].includes(page.url.pathname)}
    <div class={['dev-flag', { identified: !!buildId }]} bind:this={flag}>
      {#if buildId}
        <span class="truncate">Uuli Dev · {build}</span>
        <button
          type="button"
          aria-label="Copy Dev build ID"
          title={copyState === 'check' ? 'Build ID copied' : 'Copy build ID ' + buildId}
          onclick={copyBuild}
        >
          <Icon name={copyState} size={14} />
        </button>
        <span class="sr-only" role="status">
          {copyState === 'check'
            ? 'Build ID copied'
            : copyState === 'alert'
              ? 'Could not copy the build ID'
              : ''}
        </span>
      {:else}
        Uuli Dev · {devProfile === 'fresh'
          ? 'Fresh start'
          : 'Local'}{#if import.meta.env.VITE_UULI_CHECKOUT}
          · {import.meta.env.VITE_UULI_CHECKOUT}{/if}{/if}
    </div>
  {/if}
</div>

<style>
  .sample-screen .dev-flag {
    max-inline-size: calc(100vw - 1rem);
  }

  /* Overlay the sample like Dev. Keep the label clear of New chat even at full sidebar width. */
  @media (min-width: 40rem) {
    .relative:has(:global(#sidebar .rail)) > .dev-flag {
      inset-inline-start: max(50%, min(50vw, 640px) + 10rem);
      max-inline-size: 20rem;
    }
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
  .dev-flag.identified {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-block: 0;
    padding-inline-end: 2px;
  }
  .dev-flag button {
    pointer-events: auto;
    display: grid;
    place-items: center;
    flex: none;
    inline-size: 26px;
    block-size: 24px;
    border-radius: 6px;
    cursor: pointer;
  }
  .dev-flag button:hover,
  .dev-flag button:focus-visible {
    background: color-mix(in srgb, currentColor 12%, transparent);
    outline-offset: -3px;
  }
  :global(.setup:has(.setup-progress)) ~ .dev-flag {
    inset-inline-start: auto;
    inset-inline-end: 1rem;
    transform: none;
    transform-origin: 100% 0;
    scale: var(--title-scale, 1);
  }
</style>
