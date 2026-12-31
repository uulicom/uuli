<script lang="ts">
  import { onMount } from 'svelte';
  import type { CoordinationInbox } from './timeline.ts';
  import Button from '#lib/ui/Button.svelte';
  let { id }: { id: string } = $props();
  let data = $state<CoordinationInbox>();
  let draft = $state('');
  let problem = $state('');
  let dialog: HTMLDialogElement;
  export function settings() {
    dialog.showModal();
  }
  export function snapshot() {
    return { id, data, busy, problem };
  }
  export function decide(ticket: string, decision: string) {
    return refresh({ ticket, decision });
  }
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
      data = next;
      problem = '';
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

<dialog
  bind:this={dialog}
  aria-label="Chat coordination"
  class="m-auto max-h-[80vh] w-[min(30rem,90vw)] rounded-16 bg-surface-card p-5 text-content-primary shadow-xl"
>
  <div class="flex flex-col gap-4 text-small">
    <div class="flex items-center justify-between">
      <h2 class="font-display text-body font-bold">Chat coordination</h2>
      <Button size="sm" variant="quiet" onclick={() => dialog.close()}>Done</Button>
    </div>
    {#if data}
      <label>
        <input
          type="checkbox"
          checked={data.discoverable}
          disabled={busy}
          onchange={() => refresh({ discoverable: !data?.discoverable })}
        /> Let other chats find this chat by title, purpose and agent
      </label>
      <form
        class="flex gap-2"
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
        Changing discovery or purpose clears exchanges and approvals. Exchanges stay on this Mac
        across restarts.
      </p>
      <label>
        <input
          type="checkbox"
          disabled={busy || (!data.available && !data.reads)}
          checked={data.reads}
          onchange={() => refresh({ reads: !data?.reads })}
        /> Allow read-only reviews of this chat’s team status and linked project, if any. Replies may
        include findings. In Plan mode this also lets the chat receive requests. Plan chats cannot start
        exchanges.
      </label>
      <p>
        {#if !data.available}Coordination is unavailable. Check the chat mode and privacy settings.{/if}
      </p>
      {#if problem}<p role="alert">{problem}</p>{/if}
      {#each data.unavailable as entry (entry.ticket)}
        <p>
          An exchange is unavailable. Check permissions or a change of agent.
          <button
            disabled={busy}
            onclick={() =>
              refresh({ ticket: entry.ticket, decision: entry.ongoing ? 'revoke' : 'stop' })}
          >
            {entry.ongoing ? 'Revoke access' : 'Stop'}
          </button>
        </p>
      {/each}
      {#each data.items.filter((x) => x.ongoing && x.grantOwner) as item (item.id)}
        <div class="border-t border-border-subtle pt-3">
          <p class="font-semibold">{item.from} → {item.to}</p>
          <p>{item.purpose}</p>
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            onclick={() => decide(item.id, 'revoke')}
          >
            Revoke ongoing access
          </Button>
        </div>
      {/each}
    {:else}<p>{problem || 'Coordination is unavailable for this chat.'}</p>{/if}
  </div>
</dialog>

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
