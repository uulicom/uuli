<script lang="ts">
  import { onMount } from 'svelte';
  import type { inbox } from '../server/coordination.ts';
  let { id }: { id: string } = $props();
  let data = $state<Awaited<ReturnType<typeof inbox>>>();
  let draft = $state('');
  let problem = $state('');
  let open = $state(false);
  let busy = $state(false);
  let version = 0;
  async function refresh(change?: object) {
    if (busy) return;
    const run = ++version;
    busy = !!change;
    try {
      const res = await fetch('/api/chats/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(change ?? {})
      });
      if (run !== version) return;
      if (res.status === 404) {
        data = undefined;
        return;
      }
      if (!res.ok) throw Error();
      const next: NonNullable<typeof data> = await res.json();
      if (run !== version) return;
      if (!data || draft === data.purpose || (change && 'purpose' in change)) draft = next.purpose;
      if (
        next.items.some(
          (x) =>
            ['pending', 'answering', 'returning', 'done', 'failed', 'ready'].includes(x.state) &&
            !data?.items.some((y) => y.id === x.id && y.state === x.state)
        )
      )
        open = true;
      data = next;
      if (change) problem = '';
    } catch {
      if (run === version) problem = 'Could not refresh. Check the chat and try again.';
    } finally {
      if (run === version) busy = false;
    }
  }
  onMount(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 4000);
    return () => {
      clearInterval(timer);
      version++;
    };
  });
</script>

{#if data}
  <details
    bind:open
    class="max-h-[40vh] shrink-0 overflow-auto border-b border-border-subtle px-4 py-1 text-sm text-content-secondary"
  >
    <summary class="cursor-pointer truncate">
      Chat coordination · {data.purpose || 'Set purpose'}
      {data.items.length ? ' · ' + data.items.length + ' exchanges' : ''}
    </summary>
    <form
      class="my-2 flex gap-2"
      onsubmit={(e) => {
        e.preventDefault();
        void refresh({ purpose: draft });
      }}
    >
      <input
        class="min-w-0 grow rounded-6 border border-border-control bg-surface-card px-2"
        bind:value={draft}
        maxlength="160"
        aria-label="Chat purpose"
        placeholder="What does this chat cover?"
      />
      <button disabled={busy || draft === data.purpose}>Save purpose</button>
    </form>
    <p>
      Other chats can find this title, purpose and agent. Changing the purpose clears exchanges and
      approvals. Exchanges stay on this Mac across restarts.
    </p>
    <label>
      <input
        type="checkbox"
        disabled={busy || (!data.available && !data.reads)}
        checked={data.reads}
        onchange={() => refresh({ reads: !data?.reads })}
      /> Allow read-only reviews of this chat’s team status and linked project, if any. Replies may include
      findings. In Plan mode this also lets the chat receive requests. Plan chats cannot start exchanges.
    </label>
    <p>
      {#if !data.available}Coordination is unavailable. Check the chat mode and privacy settings.{/if}
    </p>
    {#if problem}<p role="alert">{problem}</p>{/if}
    {#each data.unavailable as entry (entry.ticket)}
      <p>
        Exchange {entry.ticket.slice(0, 8)} is unavailable. Check permissions or a change of agent.
        <button
          disabled={busy}
          onclick={() =>
            refresh({ ticket: entry.ticket, decision: entry.ongoing ? 'revoke' : 'stop' })}
        >
          {entry.ongoing ? 'Revoke access' : 'Stop'}
        </button>
      </p>
    {/each}
    {#each data.items as item (item.id)}
      {@const act = (decision: string) => refresh({ ticket: item.id, decision })}
      <article
        class="my-3 rounded-6 border border-border-control bg-surface-card p-3 [overflow-wrap:anywhere]"
      >
        <strong>
          <bdi>{item.from}</bdi> ({item.fromId.slice(0, 8)}) → <bdi>{item.to}</bdi>
          ({item.toId.slice(0, 8)})
        </strong>
        <p>{item.state} · {item.id.slice(0, 8)} · <bdi>{item.purpose}</bdi></p>
        {#if item.progress && ['ready', 'answering', 'returning', 'failed'].includes(item.state)}<p
            role="status"
          >
            {item.progress}
          </p>{/if}
        <p class="whitespace-pre-wrap"><bdi>{item.message || 'Message to follow'}</bdi></p>
        {#if item.reply}<p><strong>Reply from {item.to}</strong> <bdi>{item.reply}</bdi></p>{/if}
        {#if item.update}<p>
            <strong>Update from {item.from}</strong> <bdi>{item.update}</bdi>
          </p>{/if}
        {#if item.state === 'pending'}<p>
            {item.message ? 'Share this message' : 'Allow a future message for this purpose'} and return
            one reply. Each AI sees up to 24 recent lines from its own chat and can check its queue. Each
            chat controls its own project reads. Ongoing allows future messages in this direction for
            this purpose until revoked.
          </p>{/if}
        <fieldset disabled={busy} class="flex flex-wrap gap-3">
          {#if item.state === 'pending' && item.source}
            <button onclick={() => act('deny')}>Deny</button>
            <button onclick={() => act('once')}>Allow once with reply</button>
            <button onclick={() => act('ongoing')}>Allow ongoing</button>
          {:else if item.state === 'failed' && item.source}<button onclick={() => act('retry')}>
              Retry failed step
            </button>
          {/if}
          {#if ['ready', 'queued', 'answering', 'returning', 'failed'].includes(item.state)}<button
              onclick={() => act('stop')}
            >
              Stop
            </button>{/if}
          {#if item.ongoing}<button onclick={() => act('revoke')}>
              Revoke ongoing access
            </button>{/if}
        </fieldset>
      </article>
    {/each}
  </details>
{/if}

<style>
  button {
    color: var(--color-accent-label);
    padding-block: 0.35rem;
    text-decoration: underline;
  }
  button:disabled {
    opacity: 0.55;
  }
</style>
