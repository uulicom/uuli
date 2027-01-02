<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { page } from '$app/state';
  import { goto, replaceState } from '$app/navigation';
  import { onDestroy, tick, untrack } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { palette } from '#lib/shell/palette.svelte.ts';
  import { recordGrid } from '#lib/chats/diagnose-grid.ts';
  import { chats, newestChatPath } from '#lib/chats/store.svelte.ts';
  import { releaseWork } from '#lib/chats/work.svelte.ts';
  import { installs } from '#lib/chats/installs.svelte.ts';
  import { grid, Tile, dragChat } from '#lib/chats/multi.svelte.ts';
  import { onPreviewActivate } from '#lib/chats/web-preview.ts';
  import { gridLayout, gridSize, nextView, type GridLayout } from '#lib/chats/workbench.ts';
  import { reportError } from '#lib/report-error.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import EmptyTile from '#lib/chats/EmptyTile.svelte';
  import ChatWindow from './ChatWindow.svelte';

  const route = $derived(page.shallow?.params?.id ?? page.params.id ?? '');
  let previous = untrack(() => route);
  let slots = $state.raw<(Tile | null)[]>([new Tile(previous)]);
  type Board = { slots: (Tile | null)[]; focus: number; zoomed: boolean };
  let parked: Board | undefined;
  let cleared = $state.raw<Board>();
  let reset = $state(0);
  const teamDrafts = new Map<string, Tile['drafts']>();
  const layoutKey = 'uuli.multi-chat.v1';
  let reportedFailure = false;
  function storageFailure() {
    if (!reportedFailure) recordGrid('storage-failed');
    reportedFailure = true;
  }
  const availableChats = $derived(
    new Set(chats.list.filter((c) => !c.archived_at).map((c) => c.id))
  );
  let focus = $state(0);
  // Keep the active chat and its native permissions until a chat is chosen.
  let destination = $state(-1);
  const selected = $derived(destination >= 0 ? destination : focus);
  let multi = $state(false);
  let zoomed = $state(false);
  let root = $state<HTMLDivElement>();
  let width = $state(0),
    height = $state(0);
  let preferred = $state(6);
  let source = $state(-1),
    hover = $state(-1);
  const max = $derived(gridSize(width, height).capacity);
  const layout = $derived(gridSize(width, height, preferred));
  const size = $derived(multi && !zoomed ? layout.capacity : 1);
  const start = $derived(Math.floor(focus / size) * size);
  const last = $derived(slots.findLastIndex(Boolean));
  const pages = $derived(Math.max(1, Math.ceil((last + 1) / size)));
  const active = $derived(slots[focus]?.concealed ? undefined : slots[focus]?.current.id);
  const icon =
    'pressable grid size-7 place-items-center rounded-8 hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label disabled:opacity-40';

  $effect(() => {
    if (!multi) return;
    const layout = gridLayout({ slots, focus, zoomed, preferred }, availableChats);
    try {
      if (layout) localStorage.setItem(layoutKey, JSON.stringify(layout));
      else localStorage.removeItem(layoutKey);
    } catch {
      storageFailure();
    }
  });
  function readGrid(): Board | undefined {
    let saved: GridLayout | undefined;
    try {
      saved = gridLayout(JSON.parse(localStorage.getItem(layoutKey) ?? 'null'), availableChats);
    } catch {
      storageFailure();
      return;
    }
    if (!saved) return;
    recordGrid('restore');
    preferred = saved.preferred;
    const drafts = new Map(mounted(slots).map((t) => [t.id, t.drafts]));
    function revive(card: NonNullable<GridLayout['slots'][number]>): Tile {
      const tile = new Tile(card.id, drafts.get(card.id), card.view);
      drafts.set(tile.id, tile.drafts);
      tile.team = card.team;
      tile.teamView = card.teamView;
      if (card.member) tile.member = revive(card.member);
      return tile;
    }
    return {
      slots: saved.slots.map((card) => (card ? revive(card) : null)),
      focus: saved.focus,
      zoomed: saved.zoomed
    };
  }
  function restore(board?: Board) {
    if (!board) return false;
    const hidden = new Set(chats.list.filter((c) => c.private).map((c) => c.id));
    const restored = board.slots.map((tile) => {
      if (!tile || !availableChats.has(tile.id)) return null;
      if (tile.member && !availableChats.has(tile.member.id)) tile.member = undefined;
      tile.concealed = hidden.has(tile.id) || hidden.has(tile.current.id);
      return tile;
    });
    const first = restored.findIndex(Boolean);
    if (first < 0 && board.slots.some(Boolean)) return false;
    replace(restored);
    focus = restored[board.focus] ? board.focus : Math.max(0, first);
    destination = first < 0 ? 0 : -1;
    zoomed = board.zoomed && first >= 0;
    return true;
  }
  function clearGrid() {
    if (cleared) {
      reset++;
      if (restore(cleared)) recordGrid('undo');
      cleared = undefined;
      return;
    }
    for (const tile of mounted(slots)) {
      if (tile.drafts.size) teamDrafts.set(tile.id, tile.drafts);
    }
    recordGrid('clear');
    cleared = { slots, focus, zoomed };
    clearDrag();
    reset++;
    replace(slots.map(() => null));
    focus = destination = 0;
  }
  function mounted(list: (Tile | null)[]) {
    return list.flatMap((t) => (t ? (t.member ? [t, t.member] : [t]) : []));
  }
  function releaseUnused(tiles: Tile[]) {
    const current = mounted(slots);
    for (const tile of tiles)
      if (!current.some((t) => t.id === tile.id)) {
        releaseWork(tile.id);
        installs.release(tile.id);
      }
  }
  function replace(next: (Tile | null)[]) {
    const old = mounted(slots);
    slots = next;
    releaseUnused(old);
  }
  function visit(tile: Tile, id: string) {
    const previous = tile.member;
    tile.member =
      id === tile.id ? undefined : new Tile(id, mounted(slots).find((t) => t.id === id)?.drafts);
    if (previous) releaseUnused([previous]);
  }
  $effect(() => {
    chats.onMissing = (id) => {
      const open = mounted(slots).some((tile) => tile.id === id);
      if (!open) return;
      chats.list = chats.list.filter((row) => row.id !== id);
      for (const tile of slots) if (tile?.member?.id === id) visit(tile, tile.id);
      if (slots.some((tile) => tile?.id === id)) remove(-1, id);
      else if (!multi && route === id && active)
        void goto('/chats/' + encodeURIComponent(active), { replace: true });
    };
    return () => {
      delete chats.onMissing;
    };
  });
  let memberNavigation: { tile: Tile; id: string } | undefined;
  onDestroy(() => {
    replace([]);
    grid.openChat = undefined;
    grid.active = false;
    grid.inspector = false;
    grid.selected = undefined;
    grid.dragging = grid.dragTitle = undefined;
    chats.open = null;
  });
  $effect.pre(() => {
    grid.active = multi;
    grid.openChat = multi ? openChat : undefined;
    grid.selected = multi ? active : undefined;
    chats.open = active ?? null;
    if (active) {
      delete chats.unread[active];
      const reply = chats.list.find((c) => c.id === active)?.unreadReply;
      if (reply) chats.openedReply[active] = reply;
    }
    // Keep native capability checks tied to the chat the person is using.
    // Shallow navigation does not reload the other conversations or move the caret.
    if (multi && active && route === previous && active !== route) {
      previous = active;
      void replaceState('/chats/' + encodeURIComponent(active), page.state);
    }
  });
  $effect.pre(() => {
    if (!multi || destination < start || destination >= start + size || slots[destination])
      destination = -1;
  });
  // The drawer only fills an explicitly selected empty slot. Command K also
  // targets occupied panes, even if the result is open elsewhere in the grid.
  function openChat(id: string, target: 'empty' | 'selected' | 'single') {
    if (target === 'single') {
      void toggleLayout(id);
      return true;
    }
    if (target === 'empty' && destination < 0) return false;
    const tile = slots[selected];
    if (tile?.current.id === id) return true;
    if (tile?.id === id && !tile.concealed) visit(tile, id);
    else place(selected, id);
    return true;
  }
  // A normal sidebar click or deep link targets the focused slot. An explicit
  // drop always creates a separate view, even for a chat that is already open.
  $effect.pre(() => {
    const id = route;
    if (!id || id === previous) return;
    destination = -1;
    previous = id;
    untrack(() => {
      const pending = memberNavigation;
      memberNavigation = undefined;
      if (pending?.id === id && slots.includes(pending.tile)) {
        focus = slots.indexOf(pending.tile);
        visit(pending.tile, id);
        return;
      }
      const current = slots[focus];
      if (current?.member && current.id === id) {
        visit(current, id);
        return;
      }
      const found = slots.findIndex((t) => t?.current.id === id);
      if (found >= 0) focus = found;
      else place(focus, id);
    });
  });
  function place(pos: number, id: string) {
    cleared = undefined;
    destination = -1;
    // Drafts belong to the chat across pages. Only visible cards reserve a view.
    const drafts = mounted(slots).find((t) => t.id === id)?.drafts ?? teamDrafts.get(id);
    const matches = slots
      .slice(start, start + size)
      .flatMap((t, i) =>
        start + i !== pos && t && !t.concealed && t.current.id === id ? [t.current] : []
      );
    const tile = new Tile(
      id,
      drafts,
      matches.length
        ? nextView(
            matches[0].available,
            matches.map((t) => t.view)
          )
        : 'chat'
    );
    const next = slots.slice();
    next[pos] = tile;
    replace(next);
    focus = pos;
  }
  function toggle() {
    return toggleLayout();
  }
  async function toggleLayout(singleId?: string) {
    recordGrid(multi ? 'exit' : 'enter');
    const composer = root?.querySelector<HTMLElement>('[data-current] .chat-composer');
    const before = composer?.getBoundingClientRect();
    if (!multi) {
      const remembered = parked ?? readGrid();
      parked = undefined;
      if (!restore(remembered)) {
        slots = [slots[0], null, null, null, null, null];
        preferred = 6;
      }
      multi = true;
    } else {
      const chosen = active ? slots[focus] : slots.find((t) => t && !t.concealed);
      const id = singleId ?? chosen?.current.id ?? route;
      const drafts = mounted(slots).find((tile) => tile.id === id)?.drafts ?? teamDrafts.get(id);
      parked = { slots, focus, zoomed };
      cleared = undefined;
      // Single chat gets its own inspector. Never let navigation change a parked tile.
      if (id) replace([new Tile(id, drafts)]);
      focus = 0;
      zoomed = false;
      multi = false;
      if (id && (page.shallow || id !== page.params.id))
        void goto('/chats/' + encodeURIComponent(id), {
          replace: true,
          reset: false
        });
    }
    await tick();
    if (!composer || !before?.width || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;
    const after = composer.getBoundingClientRect();
    if (after.width) {
      const moving = composer.closest<HTMLElement>('.tile');
      moving?.classList.add('arriving');
      const flight = composer.animate(
        [
          {
            transformOrigin: '0 0',
            transform:
              'translate(' +
              (before.x - after.x) +
              'px,' +
              (before.y - after.y) +
              'px) scaleX(' +
              before.width / after.width +
              ')'
          },
          { transform: 'none', transformOrigin: '0 0' }
        ],
        { duration: 360, easing: 'cubic-bezier(.2,.8,.25,1)' }
      );
      void flight.finished.catch(() => {}).finally(() => moving?.classList.remove('arriving'));
    }
  }
  function remove(pos: number, deleted?: string) {
    replace(slots.map((s, i) => (pos === i || (deleted && s?.id === deleted) ? null : s)));
    if (deleted && !slots.some(Boolean)) {
      multi = false;
      void goto(newestChatPath(), { replace: true });
      return;
    }
    zoomed = false;
    if (!slots[focus]) focus = Math.max(0, slots.findIndex(Boolean));
  }
  function turnPage(first: number) {
    const filled = slots.findIndex((s, i) => s && i >= first && i < first + size);
    focus = filled < 0 ? first : filled;
  }
  function clearDrag() {
    grid.dragging = grid.dragTitle = undefined;
    source = hover = -1;
  }
  function slotEvents(node: HTMLElement, pos: number) {
    function activate() {
      if (slots[pos]) {
        destination = -1;
        focus = pos;
      }
    }
    function followMember(e: MouseEvent) {
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        !(e.target instanceof Element)
      )
        return;
      const tile = slots[pos];
      const link = e.target.closest<HTMLAnchorElement>('a[data-member-chat],a[data-member-back]');
      if (
        !tile ||
        !link ||
        link.origin !== location.origin ||
        link.target ||
        link.hasAttribute('download')
      )
        return;
      if (!link.hasAttribute('data-member-back') && !link.closest('[data-team-inspector]')) return;
      const path = /^\/chats\/([^/]+)$/.exec(link.pathname);
      if (!path) return;
      e.preventDefault();
      const id = decodeURIComponent(path[1]);
      if (id === tile.current.id) {
        if (link.hash) void goto(link.pathname + link.hash, { reset: false });
        return;
      }
      if (multi && link.hasAttribute('data-member-chat')) {
        const existing = slots.findIndex((t) => t && !t.concealed && t.current.id === id);
        if (existing >= 0) {
          focus = existing;
          if (link.hash || route !== id) void goto(link.pathname + link.hash, { reset: false });
          return;
        }
      }
      const pending = { tile, id };
      memberNavigation = pending;
      void goto(link.pathname + link.search + link.hash, { reset: false }).finally(() => {
        if (memberNavigation === pending && route !== id) memberNavigation = undefined;
      });
    }
    function drag(e: DragEvent) {
      if (
        !multi ||
        !slots[pos] ||
        !(e.target instanceof Element) ||
        !e.target.closest('[data-tile-handle]')
      )
        return;
      source = pos;
      const id = slots[pos]!.current.id;
      const chat = chats.list.find((c) => c.id === id);
      dragChat(
        e,
        id,
        (chat?.private ? chat.sidebarTitle || chat.title : chats.titles[id] || chat?.title) ||
          'New chat'
      );
    }
    function over(e: DragEvent) {
      if (!multi || !grid.dragging || !e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = source >= 0 ? 'move' : 'copy';
      hover = pos;
    }
    function leave(e: DragEvent) {
      if (hover === pos && (!(e.relatedTarget instanceof Node) || !node.contains(e.relatedTarget)))
        hover = -1;
    }
    function drop(e: DragEvent) {
      if (!multi || !grid.dragging) return;
      e.preventDefault();
      e.stopPropagation();
      destination = -1;
      if (source >= 0) {
        const next = slots.slice();
        [next[source], next[pos]] = [next[pos], next[source]];
        slots = next;
        focus = pos;
      } else if (slots[pos]?.current.id !== grid.dragging) place(pos, grid.dragging);
      clearDrag();
    }
    node.addEventListener('click', followMember, true);
    node.addEventListener('pointerdown', activate, true);
    const stopPreview = onPreviewActivate(node, activate);
    node.addEventListener('focusin', activate);
    node.addEventListener('dragstart', drag);
    node.addEventListener('dragover', over, true);
    node.addEventListener('dragleave', leave);
    node.addEventListener('drop', drop, true);
    return {
      update(i: number) {
        pos = i;
      },
      destroy() {
        node.removeEventListener('click', followMember, true);
        node.removeEventListener('pointerdown', activate, true);
        stopPreview();
        node.removeEventListener('focusin', activate);
        node.removeEventListener('dragstart', drag);
        node.removeEventListener('dragover', over, true);
        node.removeEventListener('dragleave', leave);
        node.removeEventListener('drop', drop, true);
      }
    };
  }
</script>

<svelte:window
  ondragend={clearDrag}
  onkeydown={(e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) destination = -1;
    if (
      !e.repeat &&
      !e.isComposing &&
      !e.defaultPrevented &&
      !palette.open &&
      !e.altKey &&
      e.metaKey !== e.ctrlKey &&
      e.shiftKey &&
      e.code === 'KeyM' &&
      !document.querySelector('dialog[open],[aria-modal=true]')
    ) {
      e.preventDefault();
      void toggle();
    }
  }}
/>
<div
  bind:this={root}
  bind:clientWidth={width}
  bind:clientHeight={height}
  class={['flex h-full min-w-0 flex-col', { 'drag-inset': platform.os !== 'linux' || width < 640 }]}
>
  {#if multi}
    {#if grid.dragTitle}
      <div
        data-chat-drag-card
        aria-hidden="true"
        class="pointer-events-none fixed -z-10 start-0 top-0 flex items-center gap-2 max-w-64 rounded-10 border border-accent-line bg-surface-card px-3 py-2 text-small font-semibold text-content-primary shadow-2"
      >
        <Icon name="chat-bubble" size={16} class="shrink-0 text-accent-label" />
        <span class="truncate">{grid.dragTitle}</span>
      </div>
    {/if}
    <div class="flex shrink-0 items-center gap-2 px-3 pb-2 text-small text-content-secondary">
      <Icon name="grid-four" class="text-accent-label" />
      <strong class="truncate font-semibold text-content-primary">Multi Chat</strong>
      <div class="ms-auto"></div>
      {#if zoomed}
        <button class="pressable flex items-center gap-1.5" onclick={() => (zoomed = false)}>
          <Icon name="dock-small" size={15} />Restore grid
        </button>
      {:else}
        {#if pages > 1}
          <button
            class={icon}
            aria-label="Previous chats"
            disabled={!start}
            onclick={() => turnPage(start - size)}
          >
            <Icon name="chevron-right" class="rotate-180" size={15} />
          </button>
          <span>{start / size + 1}/{pages}</span>
          <button
            class={icon}
            aria-label="Next chats"
            disabled={start + size > last}
            onclick={() => turnPage(start + size)}
          >
            <Icon name="chevron-right" size={15} />
          </button>
        {/if}
        <div
          role="group"
          aria-label="Grid layout"
          class="flex rounded-8 border border-border-subtle bg-surface-card p-0.5"
        >
          {#each [2, 3, 4, 6].filter((n) => n <= max && gridSize(width, height, n).capacity === n) as n}
            <button
              class={icon}
              aria-pressed={size === n}
              title={n + ' chats'}
              aria-label={n + ' chats'}
              onclick={() => (preferred = n)}
            >
              <Icon
                name={n === 2
                  ? 'split-terminal'
                  : n === 3
                    ? 'grid-three'
                    : n === 4
                      ? 'grid-four'
                      : 'grid-six'}
                size={16}
              />
            </button>
          {/each}
        </div>
        <button
          type="button"
          class="pressable flex shrink-0 items-center gap-1 rounded-8 px-2 py-1 enabled:hover:bg-surface-card-hover disabled:opacity-40"
          title={cleared ? 'Restore the previous grid' : 'Clear all cards without deleting chats'}
          disabled={!cleared && last < 0}
          onclick={clearGrid}
        >
          {#if cleared}<Icon name="undo" size={16} />Undo{:else}Clear{/if}
        </button>
      {/if}
      <button
        class="pressable flex items-center gap-1 rounded-8 px-2 py-1 hover:bg-surface-card-hover"
        onclick={toggle}
        aria-label="Exit Multi Chat"
      >
        <Icon name="x" size={16} />Exit
      </button>
    </div>
  {/if}
  <div
    class={['grid min-h-0 flex-1', { board: multi }]}
    style:grid-template-columns={'repeat(' + Math.min(size, layout.columns) + ',minmax(0,1fr))'}
    style:grid-template-rows={'repeat(' + Math.ceil(size / layout.columns) + ',minmax(0,1fr))'}
  >
    {#each slots as tile, i (tile ?? i)}
      {const visible = $derived(i >= start && i < start + size)}
      <div
        {@attach fromAction(slotEvents, () => i)}
        hidden={!visible}
        inert={!visible}
        data-current={selected === i ? '' : undefined}
        class={['relative min-h-0 min-w-0', { tile: multi, empty: !tile }]}
      >
        {#if tile?.concealed}
          <div class="relative flex size-full items-center justify-center overflow-hidden">
            <!-- Never mount private text, media or native previews behind the blur. -->
            <div
              aria-hidden="true"
              class="pointer-events-none absolute inset-0 flex flex-col justify-center gap-5 p-7 opacity-50 blur-md"
            >
              {#each [false, true, false, true] as reply}
                <div
                  class="flex flex-col gap-2 rounded-12 p-4 {reply
                    ? 'w-3/4 bg-surface-card'
                    : 'ms-auto w-1/2 bg-accent-surface'}"
                >
                  <div class="h-2 w-5/6 rounded-full bg-content-muted"></div>
                  <div class="h-2 w-1/2 rounded-full bg-content-muted"></div>
                </div>
              {/each}
            </div>
            <button
              type="button"
              class="{icon} absolute end-2 top-2"
              aria-label="Remove from grid"
              onclick={() => remove(i)}
            >
              <Icon name="x" size={16} />
            </button>
            <Button
              variant="secondary"
              class="relative gap-2 shadow-1"
              onclick={() => {
                focus = i;
                destination = -1;
                tile.concealed = false;
              }}
            >
              <Icon name="lock" size={16} />Show Private Chat
            </Button>
          </div>
        {:else if tile}
          <svelte:boundary onerror={(error) => reportError(error, 'the page')}>
            <ChatWindow
              slotIndex={i}
              {tile}
              {multi}
              {visible}
              focused={selected === i && !tile.member}
              {zoomed}
              expand={() => {
                focus = i;
                zoomed = !zoomed;
              }}
              close={(deleted) => remove(i, deleted)}
              enter={toggle}
            >
              {#snippet memberThread(member: Tile)}
                {#key member}
                  <ChatWindow
                    slotIndex={i}
                    tile={member}
                    memberOf={tile.id}
                    {multi}
                    {visible}
                    focused={selected === i}
                    {zoomed}
                    expand={() => {
                      focus = i;
                      zoomed = !zoomed;
                    }}
                    close={(deleted) => {
                      if (deleted)
                        void goto('/chats/' + encodeURIComponent(tile.id), { replace: true });
                      else remove(i);
                    }}
                    enter={toggle}
                  />
                {/key}
              {/snippet}
            </ChatWindow>
            {#snippet failed(_, reset)}
              <div
                role="alert"
                class="grid h-full place-content-center justify-items-center gap-3 p-4 text-small text-content-secondary"
              >
                <strong class="text-content-primary">This chat couldn’t load</strong>
                <div class="flex gap-2">
                  <Button size="sm" onclick={reset}>Retry chat</Button>
                  {#if multi}<Button variant="secondary" size="sm" onclick={() => remove(i)}>
                      Remove from grid
                    </Button>{/if}
                </div>
              </div>
            {/snippet}
          </svelte:boundary>
        {:else if visible}
          {#key reset}
            <EmptyTile
              selected={destination === i}
              select={() => (destination = i)}
              choose={(id) => place(i, id)}
            />
          {/key}
        {/if}
        {#if hover === i && source !== i}
          <div
            class="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-12 border-2 border-accent text-heading font-semibold text-content-primary {tile
              ? 'bg-accent-surface'
              : 'bg-surface-card'}"
          >
            {#if tile}
              <span class="rounded-12 bg-surface-card px-4 py-2 shadow-1">
                {source >= 0 ? 'Swap views' : 'Replace view'}
              </span>
            {:else}
              <span
                class="grid size-10 place-items-center rounded-12 border border-accent-line bg-accent-surface text-accent-label"
              >
                <Icon name="chat-plus" size={22} />
              </span>
              {source >= 0 ? 'Move here' : 'Open here'}
            {/if}
          </div>
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .drag-inset {
    padding-block-start: 2.5rem;
  }
  .board {
    gap: 0.5rem;
    padding: 0 0.5rem 0.5rem;
  }
  .tile {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-12);
    overflow: hidden;
    background: var(--color-surface-page);
  }
  .tile:global(.arriving) {
    overflow: visible;
    z-index: 25;
  }
  .tile[data-current] {
    border-color: var(--color-accent-line);
    box-shadow: 0 0 0 1px var(--color-accent-line);
  }
  .empty {
    border-style: dashed;
    border-color: var(--color-border-control);
    background: color-mix(in srgb, var(--color-surface-card) 45%, transparent);
  }
  @media (prefers-reduced-motion: no-preference) {
    .empty {
      animation: arrive 260ms ease-out;
    }
    @keyframes arrive {
      from {
        opacity: 0;
        transform: scale(0.98);
      }
    }
  }
</style>
