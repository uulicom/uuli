<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import ReviewChanges from './ReviewChanges.svelte';
  import {
    pausedReview,
    replyLabel,
    reviewChanges,
    type Details,
    type Ticket
  } from './workflow-activity.ts';

  let {
    ticket,
    requests,
    details,
    inline = false
  }: {
    ticket: Ticket;
    requests: Ticket[];
    details?: Details;
    inline?: boolean;
  } = $props();
  let reply = $state('');
  let busy = $state(false);
  let sent = $state('');
  let error = $state(false);
  const label = $derived(replyLabel(ticket, requests));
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

  async function decide(decision: 'resume' | 'changes', content: string) {
    if (busy || sent || (decision === 'resume' && !content)) return;
    busy = true;
    error = false;
    const { id, version } = ticket;
    try {
      await send('/api/agents', 'POST', { action: 'decide', id, version, decision, content });
      sent =
        decision === 'changes'
          ? 'Blockers sent to ' + rework?.builder + '.'
          : 'Reply sent. Resuming…';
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
  {:else if task && loaded?.version !== ticket.version}
    {#if error || loaded}<p role="alert">
        Couldn’t load the latest review. Open the run to check it.
      </p>
    {:else}<p role="status">Loading review…</p>{/if}
  {:else}
    {#if rework}
      <ReviewChanges
        {rework}
        {busy}
        compact={!details}
        submit={(note) => decide('changes', note)}
      />
    {/if}
    {#if ticket.runstate === 'needs_user'}
      {#if details?.receipt?.guidance}<p class="font-semibold copyable whitespace-pre-wrap">
          {details.receipt.guidance}
        </p>{/if}
      {#each requests as request (request.task)}
        {@const need = request.guidance}
        {#if need && (!rework || need.explicit)}
          <div class="grid gap-1">
            {#if requests.length > 1}<span class="text-caption text-content-secondary">
                {request.specialist || request.stage}
              </span>{/if}
            {#if need.explicit}
              <p class="font-semibold copyable whitespace-pre-wrap">{need.question}</p>
            {/if}
            {#if need.detail}
              <p class="copyable whitespace-pre-wrap text-content-secondary">{need.detail}</p>
            {/if}
            {#if !need.explicit}
              <p class="font-medium">{need.question}</p>
            {/if}
          </div>
        {/if}
      {/each}
      <label class="grid gap-1 text-content-secondary">
        {label}
        <textarea
          class="field w-full p-2 text-content-primary"
          rows="2"
          title={inline ? 'Enter to send, Shift+Enter for a new line' : undefined}
          maxlength="40000"
          disabled={busy}
          onkeydown={(e) => {
            if (!inline || e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229)
              return;
            e.preventDefault();
            if (!e.repeat) void decide('resume', reply.trim());
          }}
          bind:value={reply}></textarea>
      </label>
      <Button
        size="sm"
        variant={rework ? 'secondary' : 'primary'}
        disabled={busy || !reply.trim()}
        onclick={() => decide('resume', reply.trim())}
      >
        Send reply
      </Button>
    {/if}
    {#if error}<p role="alert">Couldn’t send. Check the run and try again.</p>{/if}
  {/if}
</div>
