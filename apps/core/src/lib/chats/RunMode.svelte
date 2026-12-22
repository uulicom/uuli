<script lang="ts">
  import { send } from '#lib/api.ts';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { modes, faster, type ChatMode } from './models.ts';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import type { Ticket } from './workflow-activity.ts';

  let { ticket, batch = false }: { ticket: Ticket; batch?: boolean } = $props();
  let pending = $state<{ mode: ChatMode; ticket: Ticket }>();
  let builders = $state(true);
  let restart = $state(false);
  let busy = $state(false);
  const current = $derived(modes.find((m) => m.value === ticket.mode)?.label);
  const label = $derived(batch ? 'Batch mode' : 'Mode · ' + (current ?? 'Ask me'));
  function choose(mode: ChatMode | '') {
    if (!mode) return;
    builders = !!ticket.hasBuilder && (batch || ticket.role === 'build');
    restart = false;
    pending = { mode, ticket };
  }
  async function apply() {
    if (busy || !pending) return;
    busy = true;
    const { ticket: t, mode } = pending;
    try {
      const { count } = await send<{ count: number }>('/api/agents', 'POST', {
        action: 'set_mode',
        ...(batch ? { batchId: t.batchId } : { runId: t.id, version: t.version }),
        stageRole: builders ? 'build' : 'all',
        mode,
        restart
      });
      window.dispatchEvent(new Event('uuli-chat-models'));
      window.dispatchEvent(new Event('uuli-download-access'));
      toast(
        restart
          ? 'Restarting this turn in Auto.'
          : 'Updated ' +
              count +
              (count === 1 ? ' run.' : ' runs.') +
              ' Existing prompts still need a response.'
      );
    } catch {
      toast('Couldn’t switch modes. Check the latest step and Developer Mode for this folder.');
    } finally {
      busy = false;
      pending = undefined;
      void refreshRuns();
    }
  }
</script>

{#if ticket.managed && !ticket.private && (!batch || ticket.batchId) && !['completed', 'failed', 'cancelled'].includes(ticket.runstate) && !(ticket.runstate === 'waiting_gate' && ticket.idx === ticket.chain.length - 1)}
  <Dropdown
    size="sm"
    label={batch ? 'Change mode for this batch' : label}
    value=""
    options={[{ value: '', label, disabled: true }, ...modes]}
    onchange={choose}
    disabled={busy}
  />
{/if}
{#if pending}
  {@const t = pending.ticket}
  {@const mode = pending.mode}
  {@const name = modes.find((m) => m.value === mode)?.label}
  <Confirm
    title={'Use ' + name + (batch ? ' in this batch?' : ' in this run?')}
    confirm="Change mode"
    danger={false}
    {busy}
    oncancel={() => {
      if (!busy) pending = undefined;
    }}
    onconfirm={apply}
  >
    <p class="font-medium text-content-primary wrap-anywhere">
      {t.title}{batch ? ' and the other runs in this batch' : ''}
    </p>
    {#if t.hasBuilder}
      <label class="inline-flex gap-2 items-center">
        <input
          type="checkbox"
          bind:checked={builders}
          disabled={busy}
          onchange={() => (restart = false)}
        />Builders only
      </label>
    {/if}
    <p>
      {builders ? 'Builders' : 'All agents'} in current and remaining steps will use {name}.
      Existing prompts still need a response.
    </p>
    {#if faster(mode)}
      <p>
        Requires Developer Mode. Allow ordinary edits without asking, even after reading outside
        sources.{#if mode !== 'edits'}
          Also allow commands in the checkout sandbox.{/if}
      </p>
    {/if}
    {#if mode === 'auto'}
      <p>
        Allow public page reads and enabled downloads. Starting next turn, native tools may edit
        files and run commands with your account access without asking.
      </p>
      {#if !batch && t.canRestart && (!builders || t.role === 'build')}
        <label class="inline-flex gap-2 items-center">
          <input type="checkbox" bind:checked={restart} disabled={busy} />Restart this turn in Auto
        </label>
        {#if restart}<p>
            The current turn stops. The same agent starts again in this chat and checkout. Changes
            already made stay in place.
          </p>{/if}
      {/if}
    {:else}
      <p>
        Switching away from Auto pauses active native turns. {mode === 'plan'
          ? 'Running workers pause before continuing in Plan.'
          : 'Uuli tools use the new permissions on the next call.'}
      </p>
    {/if}
  </Confirm>
{/if}
