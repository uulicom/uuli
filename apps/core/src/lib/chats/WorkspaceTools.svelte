<script lang="ts">
  import type { WorkSession } from './work.svelte.ts';
  import { onMount } from 'svelte';
  import { send } from '../api.ts';
  import Icon from '../ui/Icon.svelte';
  import Dropdown from '../ui/Dropdown.svelte';
  import { toast } from '../ui/toast.svelte.ts';

  let { chat, session }: { chat: string; session: WorkSession } = $props();
  const options = ['VS Code', 'Cursor', 'Zed', 'Finder'].map((value) => ({ value, label: value }));
  const key = 'uuli-worktree-editor';
  let editor = $state('VS Code');
  let busy = $state(false);
  onMount(() => {
    const saved = localStorage.getItem(key);
    if (saved && options.some((o) => o.value === saved)) editor = saved;
  });
  function choose(value: string) {
    editor = value;
    localStorage.setItem(key, value);
  }
  async function useTool(worktreeTool: string) {
    if (busy) return;
    busy = true;
    try {
      if (worktreeTool === 'Copy path') {
        if (!session.absolutePath) return toast('Check the session’s file access.');
        await navigator.clipboard.writeText(session.absolutePath);
        toast('Worktree path copied.');
        return;
      }
      const r = await send<{ ok: boolean }>(
        '/api/chats/' + encodeURIComponent(chat) + '/work',
        'POST',
        { session: session.id, worktreeTool }
      );
      if (!r.ok) toast('Couldn’t open this worktree. Check the session and installed apps.');
    } catch {
      toast('Couldn’t access the worktree. Try again.');
    } finally {
      busy = false;
    }
  }
</script>

<div
  data-development-row
  class="flex items-center flex-wrap gap-0.5 mt-1 text-caption text-content-secondary"
>
  <span class="min-w-0 max-w-[18rem] me-1 truncate font-mono" title={session.folder}>
    {session.branch || session.folder.split('/').at(-1)}
  </span>
  {#if session.base}<span
      title={'Started from ' + session.base}
      class="me-2 rounded-6 bg-surface-inset px-2 py-1 font-mono max-w-full truncate"
    >
      {session.base}
    </span>{/if}
  {#each ['Terminal', editor, 'Copy path'] as action}
    {@const title = action === 'Copy path' ? 'Copy worktree path' : 'Open in ' + action}
    <button
      class="row pressable p-1.5 hover:bg-accent-surface hover:text-accent-label"
      type="button"
      disabled={busy}
      {title}
      aria-label={title}
      onclick={() => void useTool(action)}
    >
      <Icon
        name={action === 'Terminal'
          ? 'terminal'
          : action === 'Copy path'
            ? 'copy'
            : action === 'Finder'
              ? 'folder'
              : 'pencil'}
        size={15}
      />
    </button>
  {/each}
  <Dropdown label="Preferred editor" {options} value={editor} onchange={choose} size="sm" />
</div>
