<script lang="ts">
  import { openInSlot } from '#lib/chats/multi.svelte.ts';
  import { onMount } from 'svelte';
  import { alerts } from '#lib/settings/alerts.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  let open = $state(false);
  let unread = $state.raw<Awaited<ReturnType<typeof alerts>>['unread']>();
  let error = $state(false);
  let revision = 0;
  const decisions = $derived(
    chats.list.filter((c) => !c.archived_at && permits.asks.some((p) => p.chat === c.id))
  );
  async function sync() {
    const current = ++revision;
    try {
      const result = await alerts({ type: 'unread' });
      if (current !== revision) return;
      unread = result.unread;
      error = false;
    } catch {
      if (current === revision) error = true;
    }
  }
  onMount(() => {
    window.addEventListener('uuli-inbox-read', sync);
    window.addEventListener('focus', sync);
    return () => {
      window.removeEventListener('uuli-inbox-read', sync);
      window.removeEventListener('focus', sync);
    };
  });
  $effect(() => {
    chats.list;
    open;
    const timer = setTimeout(sync, 100);
    return () => clearTimeout(timer);
  });
</script>

<details bind:open class="mb-2 text-small min-h-8 shrink-0">
  <summary class="row flex h-8 items-center gap-2 rounded-8 px-2 cursor-pointer font-medium">
    <Icon name="bell" size={16} />Inbox
    <span class="ms-auto text-caption text-content-secondary">
      {#if decisions.length}{decisions.length} need input{:else if unread?.total}{unread.total} unread{/if}
    </span>
    <Icon name="chevron-down" size={14} class={open ? 'rotate-180' : ''} />
  </summary>
  <div class="max-h-44 overflow-y-auto grid gap-1 p-1">
    {#if decisions.length}
      <h3 class="text-caption font-medium text-content-secondary">Needs your decision</h3>
      {#each decisions as chat (chat.id)}
        <a
          class="row rounded-8 py-1 px-2 truncate"
          onclick={(e) => openInSlot(e, chat.id, true)}
          href={'/chats/' + chat.id}
        >
          {chat.sidebarTitle || chat.title || 'Open chat'}
        </a>
      {/each}
    {/if}
    {#if error}<p role="status">Couldn’t check replies.</p>
    {:else if unread?.total}
      <h3 class="text-caption font-medium text-content-secondary">
        Unread replies · {unread.total}
      </h3>
      {#each unread.replies as reply (reply.chatId)}
        {const chat = $derived(chats.list.find((c) => c.id === reply.chatId))}
        <a
          class="row flex gap-2 items-center rounded-8 py-1 px-2 min-w-0"
          onclick={(e) => openInSlot(e, reply.chatId, true)}
          href={'/chats/' + reply.chatId}
        >
          <span class="truncate">{chat?.sidebarTitle || chat?.title || 'Open chat'}</span>
          <span class="ms-auto text-caption text-content-secondary">{reply.count}</span>
        </a>
      {/each}
    {:else if unread && !decisions.length}<p class="text-content-secondary">All caught up</p>{/if}
  </div>
</details>
