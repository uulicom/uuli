<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { serveTerminal, type SharedTab } from './terminal-share.ts';
  import { send } from '../api.ts';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import type { TerminalClient, TerminalTab } from './terminal-client.ts';

  let {
    chat,
    session,
    tabs,
    current,
    client
  }: {
    chat: string;
    session: string;
    tabs: TerminalTab[];
    current: TerminalTab;
    client: TerminalClient;
  } = $props();
  type Peer = { key: string; label: string };
  type Share = SharedTab & { title: string; phone: string };
  const endpoint = $derived('/api/chats/' + encodeURIComponent(chat) + '/terminal-share');
  let shares = $state<Share[]>([]);
  let open = $state(false);
  let paired = $state(false);
  let busy = $state(false);
  let phones = $state<Peer[]>([]);
  let problem = $state('');
  let ended = false;
  const selected = $derived(shares.find((s) => s.pty === current.ptyId));
  const requests = $derived(shares.filter((s) => s.pending));

  async function refresh() {
    try {
      const result = await send<{ paired: boolean; phones: Peer[] }>(endpoint, 'POST', {
        action: 'devices',
        session
      });
      if (!ended) {
        phones = result.phones;
        paired = result.paired;
      }
    } catch {
      phones = [];
    }
  }
  function stop(s: Share) {
    if (s.stopped) return;
    s.stopped = true;
    shares = shares.filter((item) => item.link !== s.link);
    void send(endpoint, 'POST', { action: 'stop', link: s.link }).catch(() => {});
  }
  $effect(() => {
    for (const s of shares) if (!tabs.some((t) => t.ptyId === s.pty)) stop(s);
  });
  onMount(() => {
    void refresh();
  });
  onDestroy(() => {
    ended = true;
    for (const s of shares) stop(s);
  });

  async function poll(s: Share) {
    try {
      await serveTerminal(endpoint, s, client, () =>
        tabs.some((t) => t.ptyId === s.pty && t.alive)
      );
    } catch {
      if (!s.stopped && !ended) {
        problem = 'Terminal sharing ended. Choose a connected phone to share again.';
        stop(s);
      }
    }
  }

  async function share(event: MouseEvent, phone: Peer) {
    if (!event.isTrusted || busy || selected) return;
    busy = true;
    problem = '';
    const pty = current.ptyId;
    try {
      const tab = (await client.list()).tabs.find((t) => t.ptyId === pty);
      if (!tab || ended || current.ptyId !== pty) throw Error();
      const { title, cols, rows, alive } = tab;
      const { link } = await send<{ link: string }>(endpoint, 'POST', {
        action: 'share',
        session,
        phone: phone.key,
        pty,
        title,
        cols,
        rows,
        alive
      });
      if (ended || current.ptyId !== pty) {
        await send(endpoint, 'POST', { action: 'stop', link });
        return;
      }
      shares.push({ pty, title, phone: phone.label, link, stopped: false });
      open = false;
      void poll(shares[shares.length - 1]!);
    } catch {
      problem = 'Check this chat’s project and your phone connection, then try again.';
    } finally {
      busy = false;
    }
  }

  async function revoke(s: Share) {
    s.controlling = false;
    try {
      await send(endpoint, 'POST', { action: 'release', link: s.link });
    } catch {
      stop(s);
    }
  }

  async function decide(event: MouseEvent, s: Share, allow: boolean) {
    if (!event.isTrusted || !s.pending || s.stopped) return;
    const request = s.pending;
    s.pending = undefined;
    try {
      await send(endpoint, 'POST', { action: 'decide', link: s.link, request, allow });
    } catch {
      problem = 'This request expired. Ask for control again on your phone.';
    }
  }
</script>

{#if paired || shares.length}
  <ToolbarMenu
    label="Share terminal with a paired phone"
    bind:open
    disabled={busy}
    onopen={refresh}
    class="h-7 rounded-8 px-1.5 {shares.length ? 'bg-accent-surface text-accent-label' : ''}"
    width="w-80"
  >
    {#snippet trigger()}
      <Icon name="phone" size={17} />
      {#if shares.length}<span class="ms-1 text-caption">
          {shares.some((s) => s.controlling) ? 'Control on' : 'Sharing'}
        </span>{/if}
    {/snippet}
    <div class="flex flex-col gap-2 p-2">
      {#if selected}
        <span class="font-semibold">
          {selected.title} · {selected.controlling ? 'Phone control on' : 'View only'}
        </span>
        <bdi class="break-words text-content-secondary">{selected.phone}</bdi>
        {#if selected.controlling}
          <Button variant="secondary" onclick={() => void revoke(selected!)}>
            Return to view only
          </Button>
        {/if}
        <Button
          variant="secondary"
          onclick={() => {
            stop(selected!);
            open = false;
          }}
        >
          Stop sharing this tab
        </Button>
      {:else if shares.length >= 3}
        <p class="text-content-secondary">
          Three tabs are already shared. Stop sharing one before adding another.
        </p>
      {:else if phones.length}
        <span class="font-semibold">Share this tab for viewing</span>
        <p class="text-content-secondary">
          The phone can see this tab’s history and new output, including sensitive information.
          Sharing stops after 30 minutes or when you hide the terminal. Typing needs your separate
          approval.
        </p>
        {#each phones as phone (phone.key)}
          <button
            class="flex items-center gap-2 rounded-8 px-2 py-2 text-start text-accent-label hover:bg-accent-surface"
            disabled={busy}
            onclick={(e) => share(e, phone)}
          >
            <Icon name="phone" size={16} /><span>Share with <bdi>{phone.label}</bdi></span>
          </button>
        {/each}
      {:else}
        <p class="text-content-secondary">
          Connect a paired phone and open a terminal in a linked repository to share this tab.
        </p>
      {/if}
      {#if shares.length > 1 || (!selected && shares.length)}
        <Button
          variant="quiet"
          onclick={() => {
            for (const s of shares) stop(s);
            open = false;
          }}
        >
          Stop all sharing
        </Button>
      {/if}
    </div>
  </ToolbarMenu>
{/if}
{#each requests.slice(0, 1) as s (s.link)}
  <div
    role="group"
    aria-label="Phone control request"
    class="absolute inset-x-2 top-11 z-20 flex flex-wrap items-center gap-2 rounded-12 border border-border-control bg-surface-card p-3 shadow-lg"
  >
    <div class="min-w-44 flex-1">
      <p class="font-semibold">Allow <bdi>{s.phone}</bdi> to type in {s.title}?</p>
      <p class="text-content-secondary">
        Commands run with your account permissions, even outside the project. Control lasts up to
        five minutes.
      </p>
    </div>
    <Button size="sm" variant="secondary" onclick={(e) => decide(e, s, false)}>Deny</Button>
    <Button size="sm" onclick={(e) => decide(e, s, true)}>Allow typing</Button>
  </div>
{/each}
{#if problem}
  <button
    class="absolute inset-x-2 top-11 z-20 flex items-center justify-between rounded-8 bg-surface-card p-2 text-content-secondary shadow-lg"
    onclick={() => (problem = '')}
  >
    {problem}<Icon name="x" size={16} />
  </button>
{/if}
