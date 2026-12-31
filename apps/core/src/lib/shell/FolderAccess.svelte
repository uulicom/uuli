<script lang="ts">
  import { getAbortSignal } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { get } from '#lib/api.ts';
  import { folders } from '#lib/chats/folders.svelte.ts';
  import type { folderAccess } from '#lib/server/folder-defaults.ts';
  import Icon from '#lib/ui/Icon.svelte';
  let { id, inline = true }: { id: string; inline?: boolean } = $props();
  type Access = Awaited<ReturnType<typeof folderAccess>>;
  let result = $state.raw<{ id: string; data: Access | null }>();
  const data = $derived(result?.id === id ? result.data : undefined);

  // Keep the open card in place while the same folder refreshes.
  $effect(() => {
    void folders.list;
    void folders.accessRevision;
    const folder = id;
    const signal = getAbortSignal();
    get<Access>('/api/chats/folders/' + encodeURIComponent(folder) + '?access', signal)
      .catch(() => null)
      .then((data) => {
        if (!signal.aborted) result = { id: folder, data };
      });
  });
</script>

<div class="text-caption text-content-secondary grid gap-2 px-2.5 py-2">
  {#if data === undefined}
    <span role="status">Checking access…</span>
  {:else if data}
    {#if platform.can('live-commands')}
      <div class="flex items-center gap-2">
        <Icon name="terminal" size={15} />Developer Mode
        <strong class="ms-auto">
          {data.developer === 'off'
            ? 'Off'
            : data.developer === 'stale'
              ? 'Check settings'
              : data.developer === 'profile'
                ? 'One profile'
                : data.from
                  ? 'Inherited'
                  : 'On'}
        </strong>
      </div>
      {#if data.developer !== 'off'}<span class="-mt-1 ps-6 text-content-muted">
          {data.from ? 'From ' + data.from : 'Set here'}
        </span>{/if}
    {/if}
    <div
      class="flex items-center gap-2 {platform.can('live-commands')
        ? 'border-t border-border-subtle pt-2'
        : ''}"
    >
      <Icon name="key" size={15} />Folder connections<strong class="ms-auto">
        {data.entries.length}
      </strong>
    </div>
    {#each data.entries as entry (entry.id)}
      <div class="ps-6">
        <div class="flex items-center gap-2">
          <span class="truncate" title={entry.label}>{entry.label}</span><span
            class="ms-auto shrink-0"
          >
            {entry.level === 'read' ? 'Read only' : 'Read & write'}
          </span>
        </div>
        {#if entry.from || entry.status !== 'connected'}
          <span class="text-content-muted">
            {[
              entry.from ? 'From ' + entry.from : '',
              entry.status !== 'connected' ? 'Disconnected' : ''
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        {/if}
      </div>
    {/each}
  {:else}
    <span role="status">Couldn’t check access. Open folder settings to review.</span>
  {/if}
  {#if inline}<a
      class="text-accent-label font-medium hover:underline"
      href="/folders/{encodeURIComponent(id)}"
    >
      Folder settings…
    </a>{/if}
</div>
