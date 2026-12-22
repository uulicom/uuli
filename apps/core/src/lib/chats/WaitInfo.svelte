<script lang="ts">
  import { clock } from '@uuli/contract';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import type { WaitReason } from './workflow-activity.ts';

  let {
    ticket,
    hud = false,
    onSwitch
  }: {
    ticket: { waitReason?: WaitReason };
    hud?: boolean;
    onSwitch: (event: MouseEvent) => void;
  } = $props();
  const reason = $derived(ticket.waitReason);
  let open = $state(false);
  let busy = $state(false);
  let limit = $state(1);
  let problem = $state(false);
  // A different limit can become binding as other workers finish.
  const scope = $derived(
    reason?.kind === 'concurrency_folder' ? 'folder:' + reason.folderId : reason?.kind
  );
  let editing = $state<string>();
  $effect(() => {
    if (open && scope !== editing) open = false;
  });
  function reset() {
    editing = scope;
    problem = false;
    if (reason && 'limit' in reason) limit = reason.limit;
  }
  async function save() {
    if (busy || scope !== editing || !reason || !('limit' in reason)) return;
    busy = true;
    problem = false;
    try {
      await send('/api/agents', 'POST', {
        action: 'worker-limit',
        limit,
        folderId: reason.kind === 'concurrency_folder' ? reason.folderId : undefined
      });
      open = false;
      void refreshRuns();
    } catch {
      problem = true;
    } finally {
      busy = false;
    }
  }
</script>

{#if reason}
  <ToolbarMenu
    label="Why this run is waiting"
    bind:open
    onopen={reset}
    class="size-6 shrink-0 rounded-full text-content-secondary"
    width="w-72"
  >
    {#snippet trigger()}<Icon name="info" size={15} />{/snippet}
    <div class="grid gap-3 p-2">
      {#if reason.kind === 'wave'}
        <p>Waiting for Wave {reason.waitingWave} to finish before starting.</p>
      {:else if reason.kind === 'quota'}
        <p>
          Paused until {reason.provider} resets{reason.resetsAt
            ? ' at ' + clock(new Date(reason.resetsAt))
            : ''}.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onclick={(e) => {
            open = false;
            onSwitch(e);
          }}
        >
          Switch provider
        </Button>
      {:else if reason.kind === 'starting'}
        <p>Waiting for the next worker to start.</p>
      {:else}
        <p>
          Waiting for an open worker slot ({reason.active} of {reason.limit} running{reason.kind ===
          'concurrency_folder'
            ? ' in this folder'
            : ''}).
        </p>
        <p class="text-content-secondary">Raise the limit to run more agents at once.</p>
        <div class="flex items-center gap-2">
          <span class="me-auto">
            {reason.kind === 'concurrency_folder' ? 'Folder limit' : 'Global limit'}
          </span>
          <Button
            size="sm"
            variant="secondary"
            aria-label="Decrease worker limit"
            disabled={busy || limit <= 1}
            onclick={() => limit--}
          >
            −
          </Button>
          <output class="tabular-nums text-body font-semibold">{limit}</output>
          <Button
            size="sm"
            variant="secondary"
            aria-label="Increase worker limit"
            disabled={busy || limit >= 16}
            onclick={() => limit++}
          >
            +
          </Button>
        </div>
        <Button
          size="sm"
          variant="secondary"
          {busy}
          disabled={limit === reason.limit}
          onclick={save}
        >
          Save limit
        </Button>
        {#if !hud}
          <a
            class="justify-self-start text-small text-content-link hover:underline"
            onclick={() => (open = false)}
            href={reason.kind === 'concurrency_folder'
              ? '/folders/' + encodeURIComponent(reason.folderId)
              : '/settings#agent-concurrency'}
          >
            {reason.kind === 'concurrency_folder' ? 'Open Folder Settings' : 'Open in Settings'}
          </a>
        {/if}
        {#if problem}<p role="alert">Couldn’t change the worker limit. Try again.</p>{/if}
      {/if}
    </div>
  </ToolbarMenu>
{/if}
