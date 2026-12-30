<script lang="ts">
  import { grid } from '#lib/chats/multi.svelte.ts';
  import StarInvite from './StarInvite.svelte';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { palette } from './palette.svelte.ts';
  import { toasts } from '#lib/ui/toast.svelte.ts';
  import { updates } from '#lib/settings/updates.svelte.ts';
  import { page } from '$app/state';
  import { SvelteSet } from 'svelte/reactivity';
  import { chats, loadChats, readAgain, workflowReviews } from '#lib/chats/store.svelte.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { archivedFamilies } from '#lib/chats/chat-move.ts';
  import { HUD_CHANNEL, hudChat, hudWorkflowParents, workerRound } from '#lib/chats/hud.ts';
  import { watchRuns, runsByParent, runForChat } from '#lib/chats/sidebar-runs.svelte.ts';
  import { pulls, watchPulls } from '#lib/chats/pulls.svelte.ts';
  // Publish on change and when the pill starts after the dashboard.
  const dismissed = new SvelteSet<string>();
  $effect(watchPulls);
  $effect(() => {
    void loadChats();
  });
  const current = $derived.by(() => {
    const hidden = archivedFamilies(chats.list);
    return chats.list.filter((c) => !c.archived_at && !hidden.has(c.id));
  });
  const workerIds = $derived(
    chats.list
      .filter((c) => c.context?.startsWith('handoff:'))
      .map((c) => c.id)
      .join(',')
  );
  $effect(() => {
    void workerIds;
    return watchRuns(grid.selected ?? page.params.id ?? '');
  });
  const hudRows = $derived.by(() => {
    const reviews = hudWorkflowParents(workflowReviews.parents, permits.asks, runsByParent);
    const pending = new Set(permits.asks.map((a) => a.chat));
    return current.flatMap(({ id, title }) => {
      const row = hudChat(
        id,
        title,
        !!chats.thinking[id],
        !!chats.unread[id],
        chats.lines[id],
        chats.active[id],
        pending.has(id) || reviews.has(id),
        pulls.rows[id]?.state,
        workerRound(id, runForChat(id))
      );
      if (row && reviews.has(id)) {
        row.reviews++;
        row.workflow = true;
      }
      if (row?.blocker && dismissed.has(row.blocker.key)) return [];
      return row ? [row] : [];
    });
  });
  $effect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(HUD_CHANNEL);
    const publish = () => channel.postMessage({ rows: hudRows });
    channel.onmessage = ({ data }) => {
      if (data === 'snapshot') publish();
      if (data?.dismiss && hudRows.some((row) => row.blocker?.key === data.dismiss))
        dismissed.add(data.dismiss);
      if (data?.refresh && current.some((c) => c.id === data.refresh)) {
        void readAgain(data.refresh);
        window.dispatchEvent(new Event('uuli-download-access'));
        window.dispatchEvent(new Event('uuli-page-access'));
      }
    };
    $effect(() => publish());
    return () => {
      channel.postMessage({ rows: [] });
      channel.close();
    };
  });
</script>

{#if page.url.pathname.startsWith('/chats/') && page.params.id && !palette.open && !updates.review && !toasts.list.length && !permits.asks.length && !unfinished('chat:' + page.params.id).entry && !hudRows.some((row) => row.status !== 'finished' || row.reviews)}
  {#key page.params.id}<StarInvite place="idle" />{/key}
{/if}
