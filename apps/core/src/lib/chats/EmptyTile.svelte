<script lang="ts">
  import { canStartChat, chats, startChat } from './store.svelte.ts';
  import { createFolder, folders } from './folders.svelte.ts';
  import { folderTree } from './folder-tree.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { onDestroy, tick } from 'svelte';

  let {
    selected,
    select,
    choose
  }: { selected: boolean; select: () => void; choose: (id: string) => void } = $props();
  let mode = $state<'chat' | 'folder' | 'new'>();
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
  const paths = $derived(new Map(folderTree(folders.list).map(({ f, path }) => [f.id, path])));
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
            folder: c.folder_id ? paths.get(c.folder_id) : undefined
          }))
      : [
          { id: '', label: 'Outside folders', folder: '' },
          ...Array.from(paths, ([id, label]) => ({ id, label, folder: '' }))
        ]
  );
  const hits = $derived(
    rows.filter((r) =>
      (r.label + ' ' + (r.folder ?? '')).toLowerCase().includes(query.trim().toLowerCase())
    )
  );
  async function open(next: typeof mode) {
    if (busy) return;
    if (next === 'new') {
      name = hits.length ? '' : query.trim().slice(0, 60);
      parent = '';
      retryFolder = undefined;
    } else if (mode !== 'new') query = '';
    mode = next;
    await tick();
    field?.focus();
  }
  async function pick(id: string) {
    if (busy) return;
    if (mode === 'chat') return choose(id);
    busy = true;
    try {
      if (mode === 'new' && !id) {
        const title = name.replace(/\s+/g, ' ').trim();
        if (!title || !canStartChat()) return;
        const folder = await createFolder(title, parent || null);
        if (!folder) return;
        id = folder.id;
      }
      const chat = await startChat('', undefined, { folder: id || undefined, inSlot: true });
      if (disposed) return;
      if (chat) choose(chat);
      // Retrying a failed chat must not create another folder.
      else if (mode === 'new') retryFolder = id;
    } finally {
      busy = false;
    }
  }
</script>

<div
  class="flex h-full min-w-0 flex-col items-center justify-center p-4 text-small text-content-secondary"
>
  {#if mode === 'new'}
    <form
      class="flex max-h-full w-full max-w-96 flex-col gap-3 overflow-y-auto p-1"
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
          {retryFolder ? 'Retry chat' : 'Create folder and chat'}
        </Button>
      </div>
    </form>
  {:else if mode}
    <div class="flex h-72 min-h-0 w-full max-w-96 flex-col gap-2">
      <div class="flex items-center gap-2">
        <button
          class="pressable rounded-8 p-2 hover:bg-surface-inset"
          aria-label="Back"
          disabled={busy}
          onclick={() => open(undefined)}
        >
          <Icon name="arrow-right" class="rotate-180" />
        </button>
        <label
          class="flex min-w-0 flex-1 items-center gap-2 rounded-10 border border-border-control bg-surface-card px-3 py-2 text-content-muted shadow-1 focus-within:border-accent-line focus-within:text-accent-label"
        >
          <Icon name="search" size={16} />
          <input
            bind:this={field}
            bind:value={query}
            class="min-w-0 flex-1 bg-transparent text-content-primary outline-none"
            placeholder={mode === 'chat' ? 'Search chats' : 'Search folders'}
            aria-label={mode === 'chat' ? 'Search chats' : 'Search folders'}
            onkeydown={(e) => {
              if (e.isComposing) return;
              if (e.key === 'Escape') void open(undefined);
              if (e.key === 'Enter' && hits[0]) void pick(hits[0].id);
            }}
          />
        </label>
        {#if mode === 'folder'}
          <Button variant="secondary" size="sm" disabled={busy} onclick={() => open('new')}>
            <Icon name="folder-plus" size={16} class="text-accent-label" />New Folder
          </Button>
        {/if}
      </div>
      <div class="min-h-0 max-h-60 overflow-y-auto">
        {#each hits as row (row.id)}
          <button
            class="pressable flex w-full items-center gap-2 rounded-8 px-2.5 py-2 text-start hover:bg-surface-inset hover:text-content-primary"
            disabled={busy}
            onclick={() => pick(row.id)}
          >
            <Icon name={mode === 'chat' || !row.id ? 'chat-bubble' : 'chat-folder'} size={16} />
            <span class={mode === 'chat' ? 'truncate' : 'min-w-0 break-words'}>
              {row.label}
            </span>
            {#if row.folder}<span
                title={row.folder}
                class="ms-auto max-w-[38%] truncate text-caption text-content-muted"
              >
                {row.folder}
              </span>{/if}
          </button>
        {:else}<p class="p-4 text-center">No matches</p>{/each}
      </div>
    </div>
  {:else}
    <button
      type="button"
      class="flex flex-col items-center after:absolute after:inset-0"
      aria-pressed={selected}
      aria-label="Open a chat from the sidebar here"
      onclick={select}
    >
      <span
        class="mb-3 grid size-10 place-items-center rounded-12 border border-border-subtle bg-surface-card text-content-muted"
      >
        <Icon name="chat-plus" size={21} />
      </span>
      <strong class="mb-3 font-medium text-content-primary">
        {selected ? 'Pick a chat from the sidebar' : 'Drop a chat here'}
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
