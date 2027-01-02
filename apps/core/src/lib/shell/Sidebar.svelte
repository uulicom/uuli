<script lang="ts">
  import { grid } from '#lib/chats/multi.svelte.ts';
  import InlineResize from '../ui/InlineResize.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { page } from '$app/state';
  import { innerWidth } from 'svelte/reactivity/window';
  import { kept, waitingCount } from '#lib/keepers/store.svelte.ts';
  import Count from '#lib/ui/Count.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { glideFrom, glideTo, settle } from '#lib/ui/motion.ts';
  import KeepAwake from './KeepAwake.svelte';
  import UsagePopup from '#lib/usage/UsagePopup.svelte';
  import Breather from './Breather.svelte';
  import { get } from '#lib/api.ts';
  import AgentShortcut from './AgentShortcut.svelte';
  import type { SidebarFace } from './chat-agents.ts';
  import SearchButton from './SearchButton.svelte';
  import { palette } from './palette.svelte.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { folders, loadFolders } from '#lib/chats/folders.svelte.ts';
  import { sidebar } from '#lib/chats/sidebar-runs.svelte.ts';
  import ChatList from './ChatList.svelte';
  import { placeNotices, placesFor, type Notice, type Place } from './places.ts';

  import { shortcuts, shortcutKey } from './shortcuts.ts';
  import CustomizeSidebar from './CustomizeSidebar.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let editing = $state(false);
  function readShortcuts() {
    try {
      return JSON.parse(localStorage.getItem(shortcutKey) ?? 'null');
    } catch {
      return null;
    }
  }
  let order = $state.raw<unknown>(readShortcuts());
  let height = $state(0),
    contentHeight = $state(0);
  const scrolling = $derived(height > 0 && contentHeight > height);
  function change(items: Place[]) {
    order = items.map((p) => p.href);
    try {
      localStorage.setItem(shortcutKey, JSON.stringify(order));
    } catch {
      toast('This sidebar layout is available until you close the window.');
    }
  }

  let faces = $state.raw(new Map<string, SidebarFace>());
  $effect(() => {
    let revision = 0;
    async function refresh() {
      const request = ++revision;
      const data = await get<SidebarFace[]>('/api/agents/faces?rail').catch(() => null);
      if (request === revision && data) faces = new Map(data.map((face) => [face.id, face]));
    }
    void refresh();
    window.addEventListener('uuli:agents-changed', refresh);
    return () => {
      revision++;
      window.removeEventListener('uuli:agents-changed', refresh);
    };
  });

  const portraits = $derived([...faces.values()].filter((face) => !face.removed));
  /** At phone width, whether the menu button has opened the sidebar over the page. */
  let { open = false }: { open?: boolean } = $props();

  import { DropdownMenu } from 'bits-ui';
  import { goto } from '$app/navigation';
  const w = $derived(platform.words);

  const here = (href: string) =>
    href === '/chats' && page.url.pathname.startsWith('/folders')
      ? true
      : page.url.pathname === '/agents' && page.url.searchParams.get('tab') === 'connections'
        ? href === '/agents?tab=connections'
        : page.url.pathname === href || page.url.pathname.startsWith(`${href}/`);

  // A folder or run is useful history even before a first conversation.
  $effect(() => {
    void loadFolders();
  });
  const emptyHome = $derived(
    here('/home') &&
      !platform.sample &&
      !chats.list.length &&
      !folders.list.length &&
      !sidebar.runs.length &&
      !Object.keys(chats.thinking).length
  );
  const railOnly = $derived(emptyHome && !open && !palette.newChat && !palette.folder);

  const notices = $derived(placeNotices(waitingCount(), kept.open));
  // Chats that are simply here when the app opens do not play in; a new one is news.
  $effect(() => settle(900));

  // Resizable: drag the edge, or focus it and use the arrow keys; a double-click goes back to the
  // default. The width is a per-viewer convenience, kept in local storage when it is there.
  const MIN = 280;
  const MAX = 640;
  const DEFAULT = 356;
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
  // Preserve the preferred size across window resizes. The phone drawer overlays the page.
  let preferred = $state(stored());
  const viewport = $derived(innerWidth.current ?? MAX * 2);
  const collapsed = $derived(
    !open && viewport >= 640 && (grid.active ? viewport < 1180 : grid.inspector && viewport < 1440)
  );
  let peek = $state(false);
  $effect(() => {
    void page.url.pathname;
    void grid.selected;
    void collapsed;
    void grid.dragging;
    peek = false;
  });
  const limit = $derived(clamp(open ? viewport - 48 : Math.floor(viewport / 2)));
  const width = $derived(Math.min(preferred, limit));
  let dragging = $state(false);
  function keep(w?: number) {
    preferred = w === undefined ? DEFAULT : Math.min(limit, clamp(w));
    try {
      localStorage.setItem(KEY, String(preferred));
    } catch {
      // No storage: the width lasts until the window closes.
    }
  }
  const places = $derived(placesFor(w.system));
  const { primary, more } = $derived(shortcuts(places, order));
  const hiddenCount = $derived(more.reduce((n, p) => n + (notices[p.href]?.count ?? 0), 0));
  const extra = $derived(more.filter((p) => p.group === 'you'));
  const mac = $derived(more.filter((p) => p.group === 'mac'));
  const moreActive = $derived([...extra, ...mac].some((p) => here(p.href)));
  const rail =
    'shortcut pressable relative isolate grid size-9 shrink-0 place-items-center rounded-10 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary aria-[current=page]:text-accent-label aria-[current=page]:bg-accent-surface';
  const item =
    'text-small flex min-h-8 items-center gap-2 rounded-8 px-2.5 font-medium data-highlighted:bg-surface-inset cursor-default';
</script>

<!-- The one "you are here" highlight: it leaves one place and arrives at the next as one move. -->
{#snippet here_mark()}
  <span
    class="bg-accent-surface absolute inset-0 -z-10 rounded-8"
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

{#snippet shortcut(p: Place, popup?: { open: boolean; id: string })}
  {const name = $derived(p.href === '/usage' ? 'Usage' : p.label)}
  <a
    href={p.href}
    class={rail}
    title={scrolling && !popup ? name : undefined}
    aria-label={name + (notices[p.href] ? ' · ' + notices[p.href]?.count : '')}
    aria-current={here(p.href) ? 'page' : undefined}
    aria-haspopup={popup && 'dialog'}
    aria-expanded={popup?.open}
    aria-controls={popup?.open ? popup.id : undefined}
  >
    {#if p.href === '/agents'}
      <AgentShortcut agents={portraits} active={here(p.href)} />
    {:else}<Icon name={p.icon} size={19} stroke={1.85} />{/if}
    {#if notices[p.href]}<span
        class="absolute -end-1 -top-1 grid rounded-full border-2 border-surface-window"
      >
        {@render badge(notices[p.href])}
      </span>{/if}
    {#if !popup}<span aria-hidden="true" class="tooltip">{name}</span>{/if}
  </a>
{/snippet}

{#snippet destination(p: Place)}
  <div class="flex items-center gap-0.5">
    <DropdownMenu.Item class="{item} min-w-0 flex-1" onSelect={() => void goto(p.href)}>
      <Icon name={p.icon} size={17} /><span class="flex-1">{p.label}</span>{@render badge(
        notices[p.href]
      )}
      {#if here(p.href)}<Icon name="check" size={15} />{/if}
    </DropdownMenu.Item>
    <DropdownMenu.Item
      class="grid size-8 place-items-center rounded-8 text-content-secondary data-highlighted:bg-accent-surface data-highlighted:text-accent-label"
      aria-label="Add {p.label} to sidebar"
      title="Add to sidebar"
      onSelect={() => change([...primary, p])}
    >
      <Icon name="plus" size={15} />
    </DropdownMenu.Item>
  </div>
{/snippet}

<!--
  At phone width the sidebar moves off the window rather than leaving the layout: a hidden seat
  measures 0 wide. Opened, it lies over the page.
-->
<aside
  id="sidebar"
  class="relative z-30 flex h-full shrink-0 pe-3 pb-2 max-sm:fixed max-sm:inset-y-0 {open
    ? 'max-sm:bg-surface-window max-sm:shadow-3 max-sm:max-inline-[calc(100vw-3rem)] max-sm:start-0 max-sm:z-50'
    : 'max-sm:invisible max-sm:end-full'} {dragging ? 'select-none' : ''}"
  style:inline-size={railOnly || collapsed ? 'auto' : width + 'px'}
  aria-label="Uuli"
>
  <!-- Keep the whole grip in the sidebar padding so a native preview never covers it. -->
  {#if !railOnly && !collapsed}
    <InlineResize
      label="Resize the sidebar"
      minimum={MIN}
      {limit}
      {width}
      resize={keep}
      bind:dragging
    />
  {/if}
  <!-- Only Mac window controls and the narrow drawer's menu need the first row. -->
  <nav
    aria-label="Uuli shortcuts"
    class="rail border-border-subtle flex w-[3.35rem] shrink-0 flex-col items-center gap-1 border-e {platform.os ===
    'darwin'
      ? 'mt-12'
      : 'mt-1 max-sm:mt-12'}"
  >
    {#if collapsed}
      <button
        class={rail}
        title="Show chats"
        aria-label="Show chats"
        aria-expanded={peek}
        onclick={() => (peek = !peek)}
      >
        <Icon name="menu" size={20} />
      </button>
    {/if}
    <Breather>
      {#if primary.length}
        <div
          bind:clientHeight={height}
          class="min-h-0 w-full {scrolling ? 'overflow-y-auto [scrollbar-width:none]' : ''}"
        >
          <div bind:offsetHeight={contentHeight} class="links flex flex-col items-center gap-1">
            {#each primary as p (p.href)}{@render shortcut(p)}{/each}
          </div>
        </div>
      {/if}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          class="{rail} {moreActive ? 'bg-accent-surface text-accent-label' : ''}"
          aria-label="More"
        >
          <Icon name="dots" size={20} stroke={2.5} />
          {#if hiddenCount}<span class="absolute -end-1 -top-1">
              {@render badge({ count: hiddenCount, label: 'notifications' })}
            </span>{/if}
          <span class="tooltip" aria-hidden="true">More</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="right"
            align="start"
            sideOffset={7}
            collisionPadding={8}
            class="z-[70] max-h-[90dvh] w-60 overflow-auto rounded-14 border border-border-control bg-surface-card p-1.5 text-content-primary shadow-2"
          >
            {#each extra as p (p.href)}{@render destination(p)}{/each}
            {#if mac.length}<DropdownMenu.Group>
                <DropdownMenu.GroupHeading
                  class="text-caption text-content-muted mt-1 border-t border-border-subtle px-2.5 pt-2 pb-1"
                >
                  Your {w.computer}
                </DropdownMenu.GroupHeading>
                {#each mac as p (p.href)}{@render destination(p)}{/each}
              </DropdownMenu.Group>{/if}
            {#if more.length}<DropdownMenu.Separator class="my-1 h-px bg-border-subtle" />{/if}
            <DropdownMenu.Item class={item} onSelect={() => (editing = true)}>
              <Icon name="pencil" size={16} />Customize sidebar…
            </DropdownMenu.Item>
            {#if import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV}
              <DropdownMenu.Item class={item} onSelect={() => void goto('/?again')}>
                Run reveal again
              </DropdownMenu.Item>
            {/if}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {#if railOnly}
        <div class="my-0.5 w-6 shrink-0 border-t border-border-subtle"></div>
        <SearchButton rail />
      {/if}
      <div class="flex-1"></div>
    </Breather>
    <div class="relative z-40"><KeepAwake /></div>
    {#each places.filter((p) => p.group === 'app') as p (p.href)}
      {#if p.href === '/usage'}
        <UsagePopup>{#snippet children(popup)}{@render shortcut(p, popup)}{/snippet}</UsagePopup>
      {:else}{@render shortcut(p)}{/if}
    {/each}
  </nav>
  {#if !railOnly}
    {#if collapsed && peek}
      <button
        class="fixed inset-0 cursor-default -z-10"
        aria-label="Hide chats"
        onclick={() => (peek = false)}
      ></button>
    {/if}
    <div
      class={collapsed
        ? 'absolute inset-y-0 start-[3.35rem] flex bg-surface-window shadow-3 pe-3'
        : 'contents'}
      style:inline-size={collapsed ? Math.min(width - 54, viewport - 100) + 'px' : undefined}
      hidden={collapsed && !peek}
    >
      <ChatList {faces} hereMark={here_mark} />
    </div>
  {/if}
</aside>
{#if editing}<CustomizeSidebar {primary} {more} {change} close={() => (editing = false)} />{/if}

<style>
  .tooltip {
    display: none;
    pointer-events: none;
    position: absolute;
    inset-inline-start: calc(100% + 0.4rem);
    white-space: nowrap;
    padding: 0.25rem 0.5rem;
    border-radius: var(--radius-6);
    background: var(--color-surface-inverted);
    color: var(--color-content-inverted);
    font-size: 0.75rem;
  }
  .shortcut:is(:hover, :focus-visible) {
    z-index: 40;
  }
  .shortcut:is(:hover, :focus-visible) .tooltip {
    display: block;
  }
  @media (max-height: 535px) {
    .rail,
    .links {
      gap: 0;
    }
    .rail :global(.shortcut) {
      block-size: min(2rem, 8dvh);
    }
  }
</style>
