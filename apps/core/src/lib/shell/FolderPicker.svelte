<script lang="ts">
  import { tick } from 'svelte';
  import { folderChoices, type folderTree } from '#lib/chats/folder-tree.ts';
  import type { ChatFolder } from '#lib/chats/folders.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    tree,
    moving,
    current,
    choose,
    create
  }: {
    tree: ReturnType<typeof folderTree>;
    moving?: string;
    current: string | null | undefined;
    choose: (folder: ChatFolder | null) => void;
    create: (parent?: string) => void;
  } = $props();
  let level = $state<string>();
  let query = $state('');
  let search: HTMLInputElement;
  let list: HTMLDivElement;
  const { parent, rows, filter } = $derived(folderChoices(tree, moving, level, query));

  function buttons() {
    return [...list.querySelectorAll<HTMLButtonElement>('button[data-row]')];
  }
  async function drill(id?: string, restore?: string) {
    level = id;
    await tick();
    list.scrollTop = 0;
    const target = buttons().find(
      (button) => button.dataset.folder && (!restore || button.dataset.folder === restore)
    );
    (target ?? search).focus();
  }
  function back() {
    if (parent) void drill(parent.ancestors.at(-1), parent.f.id);
  }
  function key(e: KeyboardEvent) {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.currentTarget as HTMLElement;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = buttons();
      const at = items.findIndex((button) => button === target);
      const next = e.key === 'ArrowDown' ? at + 1 : at < 0 ? items.length - 1 : at - 1;
      (items[next] ?? search).focus();
    } else if (!filter && e.key === 'ArrowLeft' && parent) {
      e.preventDefault();
      back();
    } else if (!filter && e.key === 'ArrowRight' && target.dataset.drill) {
      e.preventDefault();
      void drill(target.dataset.drill);
    } else if (target === search && e.key === 'Enter' && filter) {
      e.preventDefault();
      if (rows.length) choose(rows[0].folder);
    } else if (
      target !== search &&
      (e.key === 'Backspace' || (e.key.length === 1 && e.key !== ' '))
    ) {
      e.preventDefault();
      search.focus();
      query = e.key === 'Backspace' ? query.slice(0, -1) : query + e.key;
      list.scrollTop = 0;
    }
  }
  const action =
    'flex min-h-8 items-center gap-2 rounded-6 px-2 py-1 text-start transition-colors duration-(--motion-fast) hover:bg-surface-card-hover hover:text-content-primary focus:bg-surface-inset focus:text-content-primary focus-visible:-outline-offset-2';
</script>

<div
  role="group"
  aria-label="Choose destination"
  class="flex min-h-0 flex-col text-small text-content-secondary"
>
  <label
    class="flex shrink-0 items-center gap-2 border-b border-border-subtle px-2 py-1.5 mb-1 focus-within:border-accent-line"
  >
    <Icon name="search" size={15} class="text-content-muted" />
    <input
      onkeydown={key}
      bind:this={search}
      bind:value={query}
      oninput={() => (list.scrollTop = 0)}
      aria-label="Find folder"
      placeholder="Find folder…"
      class="min-w-0 flex-1 text-content-primary placeholder:text-content-muted outline-none"
    />
  </label>
  {#if parent && !filter}
    <div class="flex items-center gap-2 shrink-0 pe-2">
      <button onkeydown={key} type="button" class="{action} text-content-muted" onclick={back}>
        <Icon name="arrow-right" size={14} class="rotate-180 rtl:rotate-0" /> Back
      </button>
      <span class="truncate font-medium text-content-primary" title={parent.path}>
        {parent.f.name}
      </span>
    </div>
  {/if}
  <div bind:this={list} class="min-h-0 overflow-y-auto overscroll-contain">
    {#if !filter}
      <button
        onkeydown={key}
        type="button"
        data-row
        class="{action} w-full"
        onclick={() => choose(parent?.f ?? null)}
      >
        <Icon name={parent || moving ? 'chat-folder' : 'x'} size={15} />
        <span class="min-w-0 flex-1 truncate" title={parent?.path}>
          {parent ? 'Move into ' + parent.f.name : moving ? 'Top level' : 'No folder'}
        </span>
        {#if current === (parent?.f.id ?? null)}{@render check()}{/if}
      </button>
      {#if parent}{@render add(parent.f.id)}{/if}
      {#if rows.length}<hr class="border-border-subtle mx-1 my-1" />{/if}
    {/if}
    {#each rows as { folder, breadcrumb, drill: branch }, i (folder.id)}
      <div class="flex items-stretch gap-0.5">
        <button
          onkeydown={key}
          type="button"
          data-row
          data-folder={folder.id}
          data-drill={branch ? folder.id : undefined}
          aria-keyshortcuts={branch ? 'ArrowRight' : undefined}
          class="{action} min-w-0 flex-1"
          class:match={filter && i === 0}
          title={breadcrumb ? breadcrumb + ' / ' + folder.name : folder.name}
          onclick={() => choose(folder)}
        >
          <Icon name="chat-folder" size={15} />
          <span class="min-w-0 flex-1">
            <span class="block truncate">{folder.name}</span>
            {#if breadcrumb}<span class="block truncate text-caption text-content-muted">
                {breadcrumb}
              </span>{/if}
          </span>
          {#if current === folder.id}{@render check()}{/if}
        </button>
        {#if branch}
          <button
            onkeydown={key}
            type="button"
            tabindex="-1"
            class="{action} text-content-muted"
            aria-label="Show subfolders of {folder.name}"
            title="Show subfolders of {folder.name}"
            onclick={() => drill(folder.id)}
          >
            <Icon name="chevron-right" size={15} class="rtl:rotate-180" />
          </button>
        {/if}
      </div>
    {:else}
      {#if filter}<p role="status" class="px-2 py-3 text-content-muted">No folders found</p>{/if}
    {/each}
    {#if !parent && !filter}
      <hr class="border-border-subtle mx-1 my-1" />
      {@render add()}
    {/if}
  </div>
</div>

{#snippet add(id?: string)}
  <button onkeydown={key} type="button" data-row class="{action} w-full" onclick={() => create(id)}>
    <Icon name="folder-plus" size={15} />{id ? 'New subfolder…' : 'New folder…'}
  </button>
{/snippet}
{#snippet check()}
  <Icon name="check" size={14} class="text-accent-label" /><span class="sr-only">
    It is here now
  </span>
{/snippet}

<style>
  label:focus-within ~ div .match {
    background-color: var(--color-surface-inset);
    color: var(--color-content-primary);
  }
</style>
