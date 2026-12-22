<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';

  let limit = $state<number>();
  let busy = $state(false);
  let failed = $state(false);

  async function load() {
    failed = false;
    try {
      limit = await get<number>('/api/agents?worker-limit');
    } catch {
      failed = true;
    }
  }
  onMount(() => {
    void load();
  });

  async function change(next: number, undo = false) {
    const previous = limit;
    if (busy || !previous || next < 1 || next > 16) return;
    busy = true;
    limit = next;
    try {
      await send('/api/agents', 'POST', { action: 'worker-limit', limit: next });
      void refreshRuns();
      toast(
        undo ? 'Agent limit restored.' : 'Concurrent agent limit set to ' + next + '.',
        undo ? undefined : () => change(previous, true)
      );
    } catch {
      limit = previous;
      toast('Couldn’t change the agent limit. Try again.');
    } finally {
      busy = false;
    }
  }
</script>

<div class="card flex flex-wrap items-center justify-between gap-4 p-5">
  <div class="flex-1 basis-64">
    <h3 class="font-semibold">Concurrent agents</h3>
    <p class="mt-1 text-small text-content-secondary">
      How many agents can run at the same time across all folders. Individual folders can set a
      lower limit in Folder Settings.
    </p>
  </div>
  {#if failed}
    <button type="button" class="text-small text-content-link" onclick={load}>
      Retry loading the limit
    </button>
  {:else if limit !== undefined}
    <div
      role="group"
      aria-label="Concurrent agents"
      aria-busy={busy}
      class="inline-flex items-center gap-1 rounded-10 border border-border-control bg-surface-page p-0.5"
    >
      {#each [-1, 1] as delta}
        {#if delta === 1}<output class="min-w-7 text-center font-semibold tabular-nums">
            {limit}
          </output>{/if}
        <button
          type="button"
          class="pressable size-8 rounded-8 text-heading hover:bg-surface-card-hover disabled:opacity-40"
          aria-label={delta < 0 ? 'Decrease concurrent agents' : 'Increase concurrent agents'}
          disabled={delta < 0 ? limit <= 1 : limit >= 16}
          aria-disabled={busy || undefined}
          onclick={() => change(limit! + delta)}
        >
          {delta < 0 ? '−' : '+'}
        </button>
      {/each}
    </div>
  {:else}<span role="status" class="text-small text-content-secondary">Loading limit…</span>{/if}
</div>
