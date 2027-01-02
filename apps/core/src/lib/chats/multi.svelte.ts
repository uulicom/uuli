import { flushSync } from 'svelte';
import type { TeamDraft } from './team-feed.ts';
import type { InspectorPane } from './preview-tabs.svelte.ts';
import type { ChatView, TeamView, WorkbenchLayout } from './workbench.ts';

export const grid = $state<{
  active: boolean;
  inspector: boolean;
  dragging?: string;
  dragTitle?: string;
  selected?: string;
  openChat?: (id: string, target: 'empty' | 'selected' | 'single') => boolean;
}>({
  active: false,
  inspector: false
});

// Handle same-chat clicks here too. They do not cause a route change.
export function openInSlot(event: MouseEvent, id: string, single = false) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  if (grid.openChat?.(id, single ? 'single' : 'empty')) event.preventDefault();
}

// Use a private in-memory id, never put chat titles or ids on the system pasteboard.
export function dragChat(event: DragEvent, id: string, title: string) {
  if (!grid.active || !event.dataTransfer) return;
  event.dataTransfer.clearData();
  flushSync(() => {
    grid.dragging = id;
    grid.dragTitle = title;
  });
  // WebKit snapshots the rendered card as the drag starts.
  const card = document.querySelector<HTMLElement>('[data-chat-drag-card]');
  if (card) event.dataTransfer.setDragImage(card, 12, 16);
  event.dataTransfer.setData('application/x-uuli-chat', 'slot');
  event.dataTransfer.effectAllowed = 'copyMove';
}

export class Tile {
  constructor(
    readonly id: string,
    readonly drafts = new Map<string, TeamDraft>(),
    initial: ChatView = 'chat'
  ) {
    this.view = initial;
  }
  // A member chat belongs to this tile, even if it is open in a different slot.
  concealed = $state(false);
  member = $state.raw<Tile>();
  get current(): Tile {
    return this.member ?? this;
  }
  // Retain layout and standalone previews, never snippets owned by an unmounted component.
  saved?: { layout: WorkbenchLayout; tabs: InspectorPane['tabs']; preview: string };
  team = $state<string>();
  teamView = $state<TeamView>();
  view = $state<ChatView>('chat');
  available = $state<ChatView[]>(['chat']);
}
