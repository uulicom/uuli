<script lang="ts">
  import { send } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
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
      <div class="relative">
        <textarea
          class="field block resize-none w-full p-2 pe-11"
          rows="2"
          aria-label={label}
          placeholder={label + '…'}
          maxlength="40000"
          disabled={busy}
          onkeydown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            if (!e.repeat) void resume();
          }}
          bind:value={reply}></textarea>
        <button
          type="button"
          class="pressable absolute end-2 inset-be-2 inline-flex size-7 items-center justify-center rounded-8 bg-action-primary text-action-primary-label hover:bg-action-primary-hover disabled:opacity-40"
          aria-label="Send and resume"
          title="Enter to send, Shift+Enter for a new line"
          aria-busy={busy}
          disabled={busy || !reply.trim()}
          onclick={resume}
        >
          <Icon name="send" size={16} />
        </button>
      </div>
      {#if error}<p role="alert">Couldn’t send guidance. Check the run and try again.</p>{/if}
    {/if}
  {/if}
</div>
