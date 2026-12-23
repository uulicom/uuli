<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import { untrack } from 'svelte';
  import { answer, inlineRuns, permits } from '#lib/permits/permits.svelte.ts';
  import PermitCard from '#lib/permits/PermitCard.svelte';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import ReviewChanges from './ReviewChanges.svelte';
  import { pausedReview, reviewChanges, type Details, type Ticket } from './workflow-activity.ts';

  let {
    ticket,
    inline = false,
    details
  }: {
    ticket: Ticket;
    inline?: boolean;
    details?: Details;
  } = $props();
  const cards = $derived(
    permits.asks.filter((ask) => {
      const input = ask.local?.workflowInput;
      return input?.runId === ticket.id && input.version === ticket.version;
    })
  );
  // The worker chat and HUD render their own cards. An open detail view
  // takes over from PermitLayer while it is mounted, including nested drawers.
  $effect(() => {
    if (!inline || ticket.runstate !== 'needs_user') return;
    const id = ticket.id;
    untrack(() => inlineRuns.set(id, (inlineRuns.get(id) ?? 0) + 1));
    return () => {
      const n = inlineRuns.get(id) ?? 0;
      if (n <= 1) inlineRuns.delete(id);
      else inlineRuns.set(id, n - 1);
    };
  });
  let busy = $state(false);
  let sent = $state('');
  let error = $state(false);
  // The HUD and worker banner have only a ticket. Read the review once per version.
  const task = $derived(!details && pausedReview(ticket) ? ticket.task : undefined);
  let loaded = $state<Details>();
  $effect(() => {
    if (!task) return;
    let stale = false;
    get<Details>('/api/agents?details=' + encodeURIComponent(task))
      .then((data) => {
        if (!stale) loaded = data;
      })
      .catch(() => {
        if (!stale) error = true;
      });
    return () => {
      stale = true;
    };
  });
  const rework = $derived(reviewChanges(ticket, details ?? loaded));

  async function changes(note: string) {
    if (busy || sent) return;
    busy = true;
    error = false;
    const { id, version } = ticket;
    try {
      if (ticket.runstate === 'needs_user') {
        const card = cards.find((c) => c.local?.workflowInput?.rework);
        if (!card) throw Error();
        await answer(card, true, false, undefined, undefined, { changes: note });
      } else {
        await send('/api/agents', 'POST', {
          action: 'decide',
          id,
          version,
          decision: 'changes',
          content: note
        });
      }
      sent = 'Blockers sent to ' + rework?.builder + '.';
      void refreshRuns();
    } catch {
      error = true;
    } finally {
      busy = false;
    }
  }
</script>

<div class="grid gap-2 min-w-0 text-small">
  {#if sent}
    <p class="text-status-success-label" role="status">{sent}</p>
  {:else}
    {#if rework}
      <ReviewChanges {rework} {busy} compact={!details} submit={changes} />
    {:else if task && loaded?.version !== ticket.version && !error}
      <p role="status">Loading review…</p>
    {/if}
    {#if inline && ticket.runstate === 'needs_user'}
      {#each cards as ask (ask.id)}
        <PermitCard {ask} />
      {:else}
        <p class="text-content-secondary" role="status">Checking for a pending question…</p>
      {/each}
    {/if}
    {#if error}<p role="alert">Couldn’t update the review. Check the run and try again.</p>{/if}
  {/if}
</div>
