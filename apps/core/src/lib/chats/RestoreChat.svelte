<script lang="ts">
  import { tick } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import EmptyTile from './EmptyTile.svelte';
  import { folderTree } from './folder-tree.ts';
  import { folders, moveChats, unarchiveChats } from './folders.svelte.ts';

  let { id, folder, worker }: { id: string; folder: string; worker: boolean } = $props();
  let choosing = $state(false);
  let choice = $state<string>();
  let busy = $state(false);
  let failure = $state('');
  let trigger = $state<HTMLButtonElement>();
  const target = $derived(choice ?? folder);
  const path = $derived(folderTree(folders.list).find(({ f }) => f.id === target)?.path);
  const destination = $derived(path ? target : '');

  async function pickFolder(value?: string) {
    if (value !== undefined) choice = value;
    choosing = false;
    failure = '';
    await tick();
    trigger?.focus();
  }

  async function restore() {
    if (busy) return;
    busy = true;
    failure = '';
    try {
      if (worker || destination === folder) await unarchiveChats([id]);
      else await moveChats([id], destination || null, undefined, (reason) => (failure = reason));
    } catch {
      failure = 'Couldn’t confirm the restore. Refresh the chat to check.';
    } finally {
      busy = false;
    }
  }
</script>

<section class="card mx-auto max-w-[44rem] overflow-hidden text-small" aria-label="Archived chat">
  {#if choosing}
    <div class="h-[min(22rem,42vh)]">
      <EmptyTile {destination} {pickFolder} />
    </div>
  {:else}
    <div class="flex flex-wrap items-center gap-3 p-3">
      <div class="min-w-0 flex-auto">
        <p class="font-medium text-content-primary">This chat is archived</p>
        <p class="text-content-secondary">Restore it to continue the conversation.</p>
      </div>
      {#if !worker}
        <button
          bind:this={trigger}
          class="pressable flex min-w-0 max-w-full items-center gap-2 rounded-10 border border-border-control px-3 py-2 text-content-secondary hover:bg-surface-inset"
          aria-label={'Restore to ' + (path ?? 'Outside folders') + '. Choose folder'}
          title={path ?? 'Outside folders'}
          disabled={busy}
          onclick={() => (choosing = true)}
        >
          <Icon name="chat-folder" size={16} />
          <span class="truncate">{path ?? 'Outside folders'}</span>
          <Icon name="chevron-down" size={14} />
        </button>
      {/if}
      <Button {busy} onclick={restore}><Icon name="undo" size={16} />Restore chat</Button>
      {#if failure}<p role="alert" class="w-full text-status-danger-label">{failure}</p>{/if}
    </div>
  {/if}
</section>
