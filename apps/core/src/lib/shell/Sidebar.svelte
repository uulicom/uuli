<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { page } from '$app/state';
  import { kept, waitingCount } from '#lib/keepers/store.svelte.ts';
  import Count from '#lib/ui/Count.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { glideFrom, glideTo, settle } from '#lib/ui/motion.ts';
  import Breather from './Breather.svelte';
  import ChatList from './ChatList.svelte';
  import { palette } from './palette.svelte.ts';
  import { groupCount, placeNotices, PLACES, type Notice, type Place } from './places.ts';

  /** At phone width, whether the menu button has opened the sidebar over the page. */
  let { open = false }: { open?: boolean } = $props();

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);
  const keys = $derived(platform.shortcut);

  /**
   * The sidebar: the box that asks or jumps, where
   * everything is in two short groups, your chats (`ChatList.svelte`), and at the foot whether Uuli is reading.
   * "You are here" is one highlight that glides to the place you chose; the list's count marks
   * each change; a new chat rises into the top of the list and the rest make room.
   */
  const here = (href: string) =>
    page.url.pathname === href || page.url.pathname.startsWith(`${href}/`);

  const notices = $derived(placeNotices(waitingCount(), kept.open));
  const macCount = $derived(groupCount('mac', notices));
  const macPage = $derived(PLACES.find((p) => p.group === 'mac' && here(p.href)));
  // A manual toggle lasts until the active Mac page or its group's notification count changes.
  let macOpen = $derived.by(() => {
    const selected = !!macPage;
    return macCount > 0 || selected;
  });
  // Chats that are simply here when the app opens do not play in; a new one is news.
  $effect(() => settle(900));

  // Resizable: drag the edge, or focus it and use the arrow keys; a double-click goes back to the
  // default. The width is a per-viewer convenience, kept in local storage when it is there.
  const MIN = 200;
  const MAX = 420;
  const DEFAULT = 240;
  const KEY = 'uuli-sidebar-width';
  const clamp = (w: number) => Math.round(Math.min(MAX, Math.max(MIN, w)));
  function stored(): number {
    try {
      const n = Number(localStorage.getItem(KEY));
      return n ? clamp(n) : DEFAULT;
    } catch {
      return DEFAULT;
    }
  }
  let width = $state(stored());
  let dragging = $state(false);
  function keep(w: number) {
    width = clamp(w);
    try {
      localStorage.setItem(KEY, String(width));
    } catch {
      // No storage: the width lasts until the window closes.
    }
  }
  function startDrag(e: PointerEvent) {
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    dragging = true;
    const x0 = e.clientX;
    const w0 = width;
    // The edge is at the inline end: to the right in left-to-right, to the left in right-to-left.
    const sign = getComputedStyle(handle).direction === 'rtl' ? -1 : 1;
    const move = (m: PointerEvent) => keep(w0 + (m.clientX - x0) * sign);
    const stop = () => {
      dragging = false;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }
  function nudge(e: KeyboardEvent) {
    const step = e.shiftKey ? 48 : 16;
    const rtl = getComputedStyle(e.currentTarget as HTMLElement).direction === 'rtl';
    if (e.key === 'ArrowRight') keep(width + (rtl ? -step : step));
    else if (e.key === 'ArrowLeft') keep(width + (rtl ? step : -step));
    else if (e.key === 'Home') keep(MIN);
    else if (e.key === 'End') keep(MAX);
    else return;
    e.preventDefault();
  }
  // A group's own places; one that sits under another is drawn below it by `under`.
  const group = (g: Place['group']) => PLACES.filter((p) => p.group === g && !p.under);
  const under = (href: string) => PLACES.filter((p) => p.under === href);
</script>

<!-- The one "you are here" highlight: it leaves one place and arrives at the next as one move. -->
{#snippet here_mark()}
  <span
    class="bg-surface-card-hover border-border-subtle absolute inset-0 -z-10 rounded-8 border shadow-[0_1px_0_0_var(--color-border-subtle)_inset]"
    in:glideTo={{ key: 'here' }}
    out:glideFrom={{ key: 'here' }}
    aria-hidden="true"
  ></span>
{/snippet}

{#snippet badge(notice: Notice | undefined)}
  {#if notice}
    <span
      class="bg-accent-surface text-accent-label text-caption pop-in min-w-5 rounded-full px-1.5 text-center font-semibold"
      title="{notice.count} {notice.label}"
    >
      <Count value={notice.count} /><span class="sr-only"> {notice.label}</span>
    </span>
  {/if}
{/snippet}

{#snippet link(p: Place)}
  {@const on = here(p.href)}
  <a
    href={p.href}
    class="text-body pressable relative isolate flex h-8 items-center gap-2.5 rounded-8 px-2.5 font-medium {on
      ? 'text-content-primary'
      : 'text-content-secondary hover:text-content-primary hover:bg-surface-card'}"
    aria-current={on ? 'page' : undefined}
  >
    {#if on}{@render here_mark()}{/if}
    <Icon
      name={p.icon}
      size={17}
      class="ease-out-soft transition-colors duration-(--motion-base) {on
        ? 'text-accent-label'
        : ''}"
    />
    <span class="min-w-0 flex-1 truncate">{p.label}</span>
    {@render badge(notices[p.href])}
  </a>
{/snippet}

<!--
  A place with the places under it: each child sits indented on a thin line from its parent, with no
  icon of its own, so the eye reads "Home, and what you make from it" as one group.
-->
{#snippet place(p: Place)}
  {@render link(p)}
  {@const kids = under(p.href)}
  {#if kids.length}
    <div class="border-border-subtle ms-[1.15rem] flex flex-col gap-0.5 border-s ps-2">
      {#each kids as k (k.href)}
        {@const on = here(k.href)}
        <a
          href={k.href}
          class="text-small pressable relative isolate flex h-7.5 items-center rounded-8 px-2.5 font-medium {on
            ? 'text-content-primary'
            : 'text-content-secondary hover:text-content-primary hover:bg-surface-card'}"
          aria-current={on ? 'page' : undefined}
        >
          {#if on}{@render here_mark()}{/if}
          <span class="min-w-0 flex-1 truncate">{k.label}</span>
          {@render badge(notices[k.href])}
        </a>
      {/each}
    </div>
  {/if}
{/snippet}

<!--
  At phone width the sidebar moves off the window rather than leaving the layout: a hidden seat
  measures 0 wide. Opened, it lies over the page.
-->
<aside
  id="sidebar"
  class="relative z-30 flex h-full shrink-0 flex-col gap-4 px-2.5 pt-11 pb-2.5 max-sm:fixed max-sm:inset-y-0 [@media(max-height:720px)]:gap-2.5 {open
    ? 'max-sm:bg-surface-window max-sm:shadow-3 max-sm:max-inline-[calc(100vw-3rem)] max-sm:start-0 max-sm:z-50'
    : 'max-sm:invisible max-sm:end-full'} {dragging ? 'select-none' : ''}"
  style:inline-size="{width}px"
  aria-label="Uuli"
>
  <!-- The resize edge: a thin strip on the inline end, wider to grab than to see. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -- a focusable separator with a value is the ARIA window-splitter pattern, which the lint does not know -->
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize the sidebar"
    aria-valuemin={MIN}
    aria-valuemax={MAX}
    aria-valuenow={width}
    tabindex="0"
    class="group/edge absolute inset-y-0 -end-1.5 z-40 w-3 cursor-col-resize focus-visible:outline-none"
    onpointerdown={startDrag}
    ondblclick={() => keep(DEFAULT)}
    onkeydown={nudge}
  >
    <span
      class="ease-out-soft absolute inset-y-0 start-1/2 w-px -translate-x-1/2 transition-colors duration-(--motion-fast) {dragging
        ? 'bg-accent'
        : 'group-hover/edge:bg-border-strong group-focus-visible/edge:bg-accent bg-transparent'}"
    ></span>
  </div>
  <button
    type="button"
    class="bg-surface-card border-border-subtle text-content-muted hover:text-content-secondary hover:border-border-control pressable text-small flex h-8.5 items-center gap-2 rounded-10 border px-2.5 text-start"
    aria-haspopup="dialog"
    aria-keyshortcuts={keys.aria('K')}
    onclick={() => (palette.open = true)}
  >
    <Icon name="search" size={15} />
    <span class="min-w-0 flex-1 truncate">Ask or jump to…</span>
    <kbd class="text-caption font-sans">{keys.label('K')}</kbd>
  </button>

  <nav class="flex flex-col gap-0.5" aria-label="Your day">
    {#each group('you') as p (p.href)}{@render place(p)}{/each}
  </nav>

  <nav class="flex flex-col gap-0.5" aria-label="Your {w.computer}">
    <h2 class="font-sans">
      <button
        type="button"
        class="text-content-secondary text-small hover:text-content-primary hover:bg-surface-card pressable flex h-7 w-full items-center gap-1.5 rounded-8 px-2.5 text-start font-medium"
        aria-expanded={macOpen}
        aria-controls="mac-places"
        onclick={() => (macOpen = !macOpen)}
      >
        <Icon
          name="chevron-right"
          size={13}
          class="ease-out-soft transition-[rotate] duration-(--motion-fast) {macOpen
            ? 'rotate-90'
            : ''}"
        />
        <span class="min-w-0 flex-1 truncate">Your {w.computer}</span>
        {#if !macOpen && macCount}
          {@render badge({
            count: macCount,
            label: macCount === 1 ? 'notification' : 'notifications'
          })}
        {/if}
      </button>
    </h2>
    <div id="mac-places" hidden={!macOpen} class="flex flex-col gap-0.5">
      {#each group('mac') as p (p.href)}{@render place(p)}{/each}
    </div>
  </nav>

  <ChatList hereMark={here_mark} />

  <div class="flex flex-col gap-0.5">
    {#if import.meta.env.DEV}
      {#if import.meta.env.VITE_UULI_DESKTOP_DEV}
        <a
          href="/?again"
          class="text-content-secondary text-small hover:text-content-primary px-2.5 py-1.5"
        >
          Run reveal again
        </a>
      {/if}
      <a
        href="/dev/reveal-lab"
        class="text-content-secondary text-small hover:text-content-primary px-2.5 py-1.5"
      >
        Reveal lab
      </a>
    {/if}
    <div class="border-border-subtle mt-1 border-t pt-2.5">
      <Breather>
        <nav aria-label="Uuli shortcuts" class="ms-auto flex shrink-0 items-center">
          {#each group('app') as p (p.href)}
            {@const on = here(p.href)}
            {@const name = p.href === '/usage' ? 'Usage' : p.label}
            <a
              href={p.href}
              aria-label={name}
              aria-current={on ? 'page' : undefined}
              class="shortcut pressable relative isolate grid size-8 place-items-center rounded-8 {on
                ? 'text-accent-label'
                : 'text-content-secondary hover:bg-surface-card-hover hover:text-content-primary'}"
            >
              {#if on}{@render here_mark()}{/if}
              <Icon name={p.icon} size={18} stroke={1.8} />
              <span
                aria-hidden="true"
                class="tooltip pointer-events-none text-caption bg-surface-inverted text-content-inverted rounded-6 absolute end-0 bottom-full mb-1.5 hidden px-2 py-1 font-medium"
              >
                {name}
              </span>
            </a>
          {/each}
        </nav>
      </Breather>
    </div>
  </div>
</aside>

<style>
  .shortcut:focus-visible .tooltip,
  nav:not(:has(:focus-visible)) .shortcut:hover .tooltip {
    display: block;
  }
</style>
