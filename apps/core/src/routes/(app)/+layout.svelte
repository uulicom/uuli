<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import TelemetryConsent from '#lib/flow/TelemetryConsent.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { restoreTyping } from '#lib/unfinished.svelte.ts';
  onMount(restoreTyping);
  import { watchTerminals } from '#lib/chats/terminal-activity.svelte.ts';
  onMount(watchTerminals);
  import { startHud } from '#lib/settings/hud.svelte.ts';
  onMount(() => {
    if (platform.os !== 'darwin' && !platform.sample) void startHud();
  });
  import TaskSend from '#lib/ready/TaskSend.svelte';
  import { page } from '$app/state';
  import SettingsNav from '#lib/settings/SettingsNav.svelte';
  import PhoneTerminals from '#lib/chats/PhoneTerminals.svelte';
  import ConnectMobileModal from '#lib/settings/ConnectMobileModal.svelte';
  let linkPhone = $state(false);
  import { afterNavigate, goto } from '$app/navigation';
  import { tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { fade } from 'svelte/transition';
  import { dashboardEvents, openDashboardEvents } from '#lib/events/stream.svelte.ts';
  import { watchActivity } from '#lib/chats/store.svelte.ts';
  import { refreshKept } from '#lib/keepers/store.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import PermitLayer from '#lib/permits/PermitLayer.svelte';
  import { density } from '#lib/settings/density.svelte.ts';
  import { reportError } from '#lib/report-error.ts';
  import Palette from '#lib/shell/Palette.svelte';
  import { palette } from '#lib/shell/palette.svelte.ts';
  import UpdateBanner from '#lib/settings/UpdateBanner.svelte';
  import ProviderNotice from '#lib/shell/ProviderNotice.svelte';
  import WorktreeCleanup from '#lib/chats/WorktreeCleanup.svelte';
  import HudActivity from '#lib/shell/HudActivity.svelte';
  import Sidebar from '#lib/shell/Sidebar.svelte';
  import { watchAwake, respondToPhone } from '#lib/shell/awake.svelte.ts';
  import { pollWatch } from '#lib/shell/watch.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import Toasts from '#lib/ui/Toasts.svelte';

  /**
   * The dashboard's shell: the sidebar on the window's ground, and each screen on a lifted sheet.
   */
  let { children } = $props();

  let notice = $state<'preview' | 'live' | null>(null);
  let saving = $state(false);
  onMount(() => {
    if (platform.sample || page.url.pathname === '/settings') return;
    void get<{ notice: typeof notice }>('/api/telemetry?daily-notice')
      .then((result) => {
        if (
          !document.querySelector('dialog[open], [aria-modal="true"]') &&
          page.url.pathname !== '/settings'
        )
          notice = result.notice;
      })
      .catch(() => {});
  });
  async function answerNotice(dailyNotice: boolean) {
    if (saving) return;
    saving = true;
    try {
      const { saved } = await send<{ saved: boolean }>('/api/telemetry', 'POST', { dailyNotice });
      if (saved) window.dispatchEvent(new Event('daily-choice'));
    } catch {
      toast('Couldn’t save your choice. Check Settings → Diagnostics.');
    } finally {
      saving = false;
      notice = null;
    }
  }

  $effect(() => pollWatch());
  watchAwake();

  // Refresh the sidebar, Home and list as soon as sorting finishes. Poll as a fallback
  // for a sleeping window, a lost stream or a change made by a different screen.
  $effect(() => {
    const t = setInterval(() => void refreshKept(), 20_000);
    const refresh = () => void refreshKept();
    dashboardEvents.addEventListener('kept', refresh);
    dashboardEvents.addEventListener('awake', respondToPhone);
    const stopActivity = watchActivity(dashboardEvents);
    const close = openDashboardEvents();
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(t);
      stopActivity();
      close();
      dashboardEvents.removeEventListener('kept', refresh);
      dashboardEvents.removeEventListener('awake', respondToPhone);
      window.removeEventListener('focus', refresh);
    };
  });
  let back = $state('/home');
  afterNavigate(({ from, to }) => {
    if (
      to?.url.pathname === '/settings' &&
      from &&
      from.url.pathname !== '/settings' &&
      from.url.pathname !== '/'
    )
      back = from.url.pathname + from.url.search + from.url.hash;
    // Also runs on first mount. The sidebar and Home share this read.
    void refreshKept();
    menu = false;
  });

  // Below 640 px (Tailwind's `sm`, which the classes below use) the sidebar folds away and the
  // menu button opens it over the page. Choosing a screen, Escape or a tap outside closes it, and
  // widening the window past phone width does too, so the sheet is never left inert beside it.
  const phone = new MediaQuery('(width < 40rem)');
  let menu = $state(false);
  let menuButton = $state<HTMLButtonElement | undefined>();
  $effect(() => {
    if (!phone.current) menu = false;
    else if (palette.folder || palette.newChat) menu = true;
  });
  $effect(() => {
    if (palette.newChat && page.url.pathname === '/settings') void goto(back);
  });
  async function openMenu() {
    menu = true;
    await tick();
    document.querySelector<HTMLElement>('#sidebar a')?.focus();
  }
  function closeMenu() {
    menu = false;
    menuButton?.focus();
  }

  function recoverSearch(error: unknown, reset: () => void) {
    reportError(error, 'the page');
    // Let the failed dialog unmount before re-enabling the existing screen.
    queueMicrotask(() => {
      palette.open = false;
      palette.query = undefined;
      reset();
      toast('Search closed unexpectedly. Try opening it again.');
    });
  }
  function keys(e: KeyboardEvent) {
    if (
      platform.phoneDesktop &&
      (platform.os === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
      e.shiftKey &&
      !e.altKey &&
      e.code === 'KeyL'
    ) {
      e.preventDefault();
      if (!e.repeat && !document.querySelector('dialog[open]')) linkPhone = true;
      return;
    }
    // Command K's own Escape closes only Command K, which it marks by preventing the default.
    if (e.key === 'Escape' && menu && !e.defaultPrevented) {
      e.preventDefault();
      closeMenu();
      return;
    }
    // Command K on the Mac, Ctrl+K on Windows and Linux.
    if (
      !platform.shortcut.held(e) ||
      e.defaultPrevented ||
      e.isComposing ||
      e.repeat ||
      document.querySelector('dialog[open],[aria-modal="true"]')
    )
      return;
    if (e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.open = !palette.open;
    } else if (e.key === 'n') {
      e.preventDefault();
      palette.open = false;
      palette.newChat = true;
    }
  }
</script>

<svelte:window onkeydown={keys} />
{#if platform.phoneDesktop && !platform.sample}
  <PhoneTerminals />
{/if}
{#if linkPhone}
  <ConnectMobileModal close={() => (linkPhone = false)} />
{/if}

<a
  href="#screen"
  class="bg-action-primary text-action-primary-label text-small fixed start-3 top-12 z-[70] -translate-y-24 rounded-8 px-3 py-1.5 font-semibold focus:translate-y-0"
>
  Skip to the screen
</a>

<!-- At phone width the sidebar folds away; this button brings it back. -->
<button
  bind:this={menuButton}
  type="button"
  class="bg-surface-page text-content-secondary hover:text-content-primary hover:bg-surface-card pressable fixed start-1.5 top-1.5 z-50 flex size-8 items-center justify-center rounded-8 sm:hidden"
  aria-label="Menu"
  aria-expanded={menu}
  aria-controls="sidebar"
  onclick={openMenu}
>
  <Icon name="menu" />
</button>
{#if menu}
  <!-- A tap anywhere outside the open sidebar closes it, as outside Command K. -->
  <button
    type="button"
    class="bg-surface-window/70 fixed inset-0 z-40 cursor-default"
    aria-label="Close the menu"
    tabindex="-1"
    onclick={closeMenu}
    transition:fade={{ duration: ms(120) }}
  ></button>
{/if}
<div class="flex h-full" data-density={density.value} inert={palette.open}>
  {#if page.url.pathname === '/settings'}<SettingsNav open={menu} {back} />{:else}<Sidebar
      open={menu}
    />{/if}
  <div class="relative flex h-full min-w-0 flex-1 flex-col py-1.5 pe-1.5 max-sm:p-0" inert={menu}>
    <div
      class="sheet border-border-subtle absolute inset-y-1.5 start-0 end-1.5 -z-10 rounded-14 border max-sm:inset-0 max-sm:rounded-none max-sm:border-0"
      aria-hidden="true"
    ></div>
    <UpdateBanner />
    <ProviderNotice />
    <div
      id="screen"
      class="relative min-h-0 flex-1 overflow-hidden rounded-14 outline-none max-sm:rounded-none"
      tabindex="-1"
    >
      {@render children()}
    </div>
  </div>
</div>

{#if notice}
  <TelemetryConsent daily={notice} busy={saving} choose={answerNotice} />
{/if}
<WorktreeCleanup />
<svelte:boundary onerror={recoverSearch}>
  <Palette pair={() => (linkPhone = true)} />
</svelte:boundary>
<HudActivity />
<PermitLayer />
<Toasts />
<TaskSend />

<style>
  .sheet {
    background: linear-gradient(
      var(--color-surface-page) 28%,
      color-mix(in srgb, var(--color-surface-page) 50%, transparent) 83%
    );
  }

  @media print,
    (forced-colors: active),
    (prefers-contrast: more),
    (prefers-reduced-transparency: reduce) {
    .sheet {
      background: var(--color-surface-page);
    }
  }
</style>
