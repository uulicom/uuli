<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import type { Ticket } from './workflow-activity.ts';

  let { requests, inline }: { requests: Ticket[]; inline: boolean } = $props();
  let reply = $state('');
  let busy = $state(false);
  let sent = $state(false);
  let error = $state(false);
  const label = $derived(
    requests.length > 1
      ? 'Reply to these workers'
      : 'Reply to ' + (requests[0].specialist || 'the worker')
  );

  async function resume() {
    if (!reply.trim() || busy || sent) return;
    busy = true;
    error = false;
    const { id, version } = requests[0];
    try {
      await send('/api/agents', 'POST', {
        action: 'decide',
        id,
        version,
        decision: 'resume',
        content: reply.trim()
      });
      sent = true;
      void refreshRuns();
    } catch {
      error = true;
    } finally {
      busy = false;
    }
  }
</script>

<div class="grid gap-2 text-small">
  {#each requests as request (request.task)}
    {@const need = request.guidance}
    {#if need}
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
  {#if inline}
    {#if sent}
      <p class="text-status-success-label" role="status">Guidance sent. Resuming…</p>
    {:else}
      <textarea
        class="field w-full p-2"
        rows="2"
        aria-label={label}
        placeholder={label + '…'}
        maxlength="40000"
        disabled={busy}
        bind:value={reply}></textarea>
      {#if error}<p role="alert">Couldn’t send guidance. Check the run and try again.</p>{/if}
      {#if reply.trim()}
        <div class="flex justify-end">
          <Button size="sm" {busy} onclick={resume}>Send and resume</Button>
        </div>
      {/if}
    {/if}
  {/if}
</div>
