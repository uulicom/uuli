<script lang="ts">
  import { tick } from 'svelte';
  import { renameChat } from './folders.svelte.ts';

  let { id, title }: { id: string; title: string } = $props();
  let input = $state<HTMLInputElement>();
  let draft = $state('');
  let editing = $state(false);
  async function edit() {
    draft = title;
    editing = true;
    await tick();
    input?.select();
  }
  function finish() {
    if (!editing) return;
    editing = false;
    const name = draft.replace(/\s+/g, ' ').trim();
    if (name && name !== title) void renameChat(id, name);
  }
</script>

{#if editing}
  <input
    bind:this={input}
    bind:value={draft}
    maxlength={120}
    aria-label="Chat title"
    class="bg-surface-card min-w-0 w-full rounded-6 border border-border-control px-1.5 py-1 text-start focus:border-accent-line focus-visible:outline-none"
    onblur={finish}
    onkeydown={(e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        editing = false;
        e.stopPropagation();
      }
      if (e.key === 'Enter') finish();
    }}
  />
{:else}
  <button
    class="h-8 truncate text-start hover:text-accent-label rounded-6"
    title="Rename chat"
    onclick={edit}
  >
    {title}
  </button>
{/if}
