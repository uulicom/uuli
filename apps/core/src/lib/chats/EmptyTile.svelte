<script lang="ts">
  import { canStartChat, chats, startChat } from './store.svelte.ts';
  import { createFolder, folders } from './folders.svelte.ts';
  import { folderTree } from './folder-tree.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { onMount, onDestroy, tick } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';

  type Tile = { selected: boolean; select: () => void; choose: (id: string) => void };
  type Picker = { destination: string; pickFolder: (id: string | undefined) => void };
  const props: Tile | Picker = $props();
  let mode = $state<'chat' | 'folder' | 'new'>();
  onMount(() => {
    if ('pickFolder' in props) void open('folder');
  });
  let name = $state('');
  let parent = $state('');
  let retryFolder = $state<string>();
  let field = $state<HTMLInputElement>();
  let query = $state('');
  let busy = $state(false);
  let disposed = false;
  onDestroy(() => {
    disposed = true;
  });
  const tree = $derived(folderTree(folders.list));
  const paths = $derived(new Map(tree.map(({ f, path }) => [f.id, path])));
  const branches = $derived(new Set(tree.flatMap(({ f }) => (f.parent_id ? [f.parent_id] : []))));
  const collapsed = new SvelteSet<string>();
  const filter = $derived(query.trim().toLowerCase());
  let results = $state<HTMLDivElement>();
  let scroll = 0;
  const parents = $derived([
    { value: '', label: 'Top level' },
    ...Array.from(paths, ([value, label]) => ({ value, label }))
  ]);
  const rows = $derived(
    mode === 'chat'
      ? chats.list
          .filter((c) => !c.archived_at && !c.context?.startsWith('handoff:'))
          .map((c) => ({
            id: c.id,
            label: c.title,
            folder: c.folder_id ? paths.get(c.folder_id) : undefined,
            depth: 0
          }))
      : [
          { id: '', label: 'Outside folders', folder: '', depth: 0 },
          ...tree
            .filter(({ ancestors }) => filter || !ancestors.some((id) => collapsed.has(id)))
            .map(({ f, path, ancestors }) => ({
              id: f.id,
              label: filter ? path : f.name,
              folder: '',
              depth: ancestors.length
            }))
        ]
  );
  const hits = $derived(
    filter
      ? rows.filter((r) => (r.label + ' ' + (r.folder ?? '')).toLowerCase().includes(filter))
      : rows
  );
  function browse(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      void open(undefined);
    } else if (event.key === 'Enter' && event.currentTarget === field && hits[0]) {
      event.preventDefault();
      void pick(hits[0].id);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = Array.from(results?.querySelectorAll<HTMLButtonElement>('[data-pick]') ?? []);
      const at = items.findIndex((el) => el === event.currentTarget);
      const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? items.length - 1 : at - 1;
      (items[next] ?? field)?.focus();
    }
  }
  async function open(next: typeof mode) {
    if (busy) return;
    if (!next && 'pickFolder' in props) return props.pickFolder(undefined);
    if (next === 'new') {
      scroll = results?.scrollTop ?? 0;
      name = hits.length ? '' : query.trim().slice(0, 60);
      parent = '';
      retryFolder = undefined;
    } else if (mode !== 'new') {
      query = '';
      scroll = 0;
      collapsed.clear();
    }
    mode = next;
    await tick();
    field?.focus();
    if (results) results.scrollTop = scroll;
  }
  async function pick(id: string) {
    if (busy) return;
    if (mode === 'chat') return 'choose' in props && props.choose(id);
    busy = true;
    try {
      if (mode === 'new' && !id) {
        const title = name.replace(/\s+/g, ' ').trim();
        if (!title || ('choose' in props && !canStartChat())) return;
        const folder = await createFolder(title, parent || null);
        if (!folder) return;
        id = folder.id;
      }
      if ('pickFolder' in props) {
        if (!disposed) props.pickFolder(id);
        return;
      }
      const chat = await startChat('', undefined, { folder: id || undefined, inSlot: true });
      if (disposed) return;
      if (chat) props.choose(chat);
      // Retrying a failed chat must not create another folder.
      else if (mode === 'new') retryFolder = id;
    } finally {
      busy = false;
    }
  }
</script>

<div
  class="flex h-full min-w-0 flex-col text-small text-content-secondary {mode
    ? 'bg-surface-page'
    : 'items-center justify-center p-4'}"
>
  {#if mode === 'new'}
    <form
      class="flex min-h-0 w-full flex-col gap-3 overflow-y-auto p-4"
      aria-label="New Folder"
      onsubmit={(e) => {
        e.preventDefault();
        void pick(retryFolder ?? '');
      }}
    >
      <h3 class="flex items-center gap-2 text-body font-semibold text-content-primary">
        <Icon name="folder-plus" size={18} class="text-accent-label" />New Folder
      </h3>
      {#if retryFolder}
        <p role="status" class="wrap-anywhere">Created “{name.trim()}”. The chat couldn’t start.</p>
      {:else}
        <label class="flex flex-col gap-1.5">
          Folder name
          <input
            bind:this={field}
            bind:value={name}
            class="field h-8 px-2.5"
            onkeydown={(e) => {
              if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) {
                e.preventDefault();
                void open('folder');
              }
            }}
            maxlength={60}
            required
            disabled={busy}
          />
        </label>
        <div class="flex flex-col gap-1.5">
          <span>Parent folder <span class="text-content-muted">(optional)</span></span>
          <Dropdown label="Parent folder" options={parents} bind:value={parent} disabled={busy} />
        </div>
      {/if}
      <div class="mt-1 flex flex-wrap justify-end gap-2">
        <Button variant="quiet" disabled={busy} onclick={() => open('folder')}>
          {retryFolder ? 'Back' : 'Cancel'}
        </Button>
        <Button
          type="submit"
          class="bg-accent! hover:bg-accent-label!"
          disabled={!name.trim()}
          {busy}
        >
          {retryFolder
            ? 'Retry chat'
            : 'pickFolder' in props
              ? 'Create folder'
              : 'Create folder and chat'}
        </Button>
      </div>
    </form>
  {:else if mode}
    <div class="flex shrink-0 flex-col gap-2 border-b border-border-subtle p-3">
      <div class="flex items-center gap-2">
        <button
          class="pressable -ms-1 grid size-7 place-items-center rounded-8 hover:bg-surface-inset"
          aria-label="Back"
          disabled={busy}
          onclick={() => open(undefined)}
        >
          <Icon name="arrow-right" class="rotate-180 rtl:rotate-0" />
        </button>
        <h3 class="flex-1 text-body font-semibold text-content-primary">
          {'pickFolder' in props ? 'Restore to' : mode === 'folder' ? 'New chat' : 'Choose chat'}
        </h3>
        {#if mode === 'folder' && branches.size && !filter}
          <Button
            size="sm"
            variant="quiet"
            onclick={() => {
              if (collapsed.size) collapsed.clear();
              else for (const id of branches) collapsed.add(id);
            }}
          >
            {collapsed.size ? 'Expand all' : 'Collapse all'}
          </Button>
        {/if}
      </div>
      <div class="flex h-8.5 items-stretch gap-2">
        <label
          class="flex min-w-0 flex-1 items-center gap-2 rounded-10 border border-border-control bg-surface-card px-3 text-content-muted shadow-1 focus-within:border-accent-line focus-within:text-accent-label"
        >
          <Icon name="search" size={16} />
          <input
            bind:this={field}
            bind:value={query}
            class="min-w-0 flex-1 bg-transparent text-content-primary outline-none"
            placeholder={mode === 'chat' ? 'Search chats' : 'Search folders'}
            aria-label={mode === 'chat' ? 'Search chats' : 'Search folders'}
            oninput={() => {
              if (results) results.scrollTop = 0;
            }}
            onkeydown={browse}
          />
        </label>
        {#if mode === 'folder'}
          <Button
            variant="secondary"
            class="bg-surface-card shadow-1"
            disabled={busy}
            onclick={() => open('new')}
          >
            <Icon name="folder-plus" size={16} class="text-accent-label" />New Folder
          </Button>
        {/if}
      </div>
    </div>
    <div bind:this={results} class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
      {#each hits as row (row.id)}
        {const nested = $derived(mode === 'folder' && !filter && row.id)}
        {const branch = $derived(nested && branches.has(row.id))}
        <div
          class="flex min-w-0 items-center rounded-8 hover:bg-surface-inset focus-within:bg-surface-inset"
          style:padding-inline-start={nested ? Math.min(row.depth, 6) + 'rem' : undefined}
        >
          {#if branch}
            <button
              class="pressable grid size-7 shrink-0 place-items-center rounded-6 text-content-muted hover:bg-surface-card hover:text-content-primary"
              aria-label={(collapsed.has(row.id) ? 'Expand ' : 'Collapse ') + paths.get(row.id)}
              aria-expanded={!collapsed.has(row.id)}
              onclick={() =>
                collapsed.has(row.id) ? collapsed.delete(row.id) : collapsed.add(row.id)}
            >
              <Icon name={collapsed.has(row.id) ? 'chevron-right' : 'chevron-down'} size={14} />
            </button>
          {/if}
          <button
            data-pick
            aria-pressed={'destination' in props ? props.destination === row.id : undefined}
            class="pressable flex min-h-8.5 min-w-0 flex-1 items-center gap-2 rounded-8 pe-2.5 py-1.5 text-start hover:text-content-primary focus-visible:-outline-offset-2 {branch
              ? ''
              : nested && branches.size
                ? 'ps-7'
                : 'ps-2.5'}"
            aria-label={mode === 'folder' ? paths.get(row.id) : undefined}
            title={mode === 'folder' ? paths.get(row.id) : row.label}
            disabled={busy}
            onkeydown={browse}
            onclick={() => pick(row.id)}
          >
            <Icon name={mode === 'chat' || !row.id ? 'chat-bubble' : 'chat-folder'} size={16} />
            <span class={mode === 'chat' ? 'truncate' : 'min-w-0 wrap-anywhere'}>
              {row.label}
            </span>
            {#if 'destination' in props && props.destination === row.id}
              <Icon name="check" size={16} class="ms-auto text-accent-label" />
            {/if}
            {#if row.folder}<span
                title={row.folder}
                class="ms-auto max-w-[38%] truncate text-caption text-content-muted"
              >
                {row.folder}
              </span>{/if}
          </button>
        </div>
      {:else}<p class="p-4 text-center">No matches</p>{/each}
    </div>
  {:else if 'choose' in props}
    <button
      type="button"
      class="flex flex-col items-center after:absolute after:inset-0"
      aria-pressed={props.selected}
      aria-label="Open a chat from the sidebar here"
      onclick={props.select}
    >
      <span
        class="mb-3 grid size-10 place-items-center rounded-12 border border-border-subtle bg-surface-card text-content-muted"
      >
        <Icon name="chat-plus" size={21} />
      </span>
      <strong class="mb-3 font-medium text-content-primary">
        {props.selected ? 'Pick a chat from the sidebar' : 'Drop a chat here'}
      </strong>
    </button>
    <div class="relative flex flex-wrap items-center justify-center gap-2">
      <Button variant="secondary" class="bg-surface-card shadow-1" onclick={() => open('chat')}>
        <Icon name="search" size={16} class="text-accent-label" />Choose chat
      </Button>
      <Button variant="secondary" class="bg-surface-card shadow-1" onclick={() => open('folder')}>
        <Icon name="plus" size={16} class="text-accent-label" />New chat
      </Button>
    </div>
  {/if}
</div>
