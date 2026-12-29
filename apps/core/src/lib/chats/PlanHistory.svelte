<script lang="ts">
  import { send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import { defaultPolicy, levels } from './autonomy.ts';
  import type { Ticket, Details } from './workflow-activity.ts';
  import AutonomyPicker from './AutonomyPicker.svelte';
  let { ticket, details }: { ticket: Ticket; details?: Details } = $props();
  const policy = $derived(details?.autonomy ?? defaultPolicy());
  const changes = $derived(details?.changes ?? []);
  let editing = $state(false);
  let draft = $state(defaultPolicy());
  let busy = $state(false);
  let error = $state(false);
  const active = $derived(!['completed', 'cancelled', 'failed'].includes(ticket.runstate));
  async function save() {
    if (busy) return;
    busy = true;
    error = false;
    try {
      await send('/api/agents', 'POST', {
        action: 'autonomy',
        runId: ticket.id,
        version: ticket.version,
        autonomy: draft
      });
      editing = false;
      toast('Team autonomy updated for this run.');
    } catch {
      error = true;
    } finally {
      busy = false;
      void refreshRuns();
    }
  }
</script>

{#if details && ticket.managed}
  <div class="mx-4 my-2 grid gap-2 text-caption">
    {#if editing && active}
      <div class="grid gap-3 p-3 border border-border-subtle rounded-12 bg-surface-card">
        <AutonomyPicker bind:value={draft} compact />
        {#if error}<p role="alert" class="text-content-secondary">
            The plan changed. Check the latest steps, then try again.
          </p>{/if}
        <div class="flex items-center justify-end gap-3 font-semibold">
          <button type="button" disabled={busy} onclick={() => (editing = false)}>Cancel</button>
          <button
            type="button"
            disabled={busy}
            class="rounded-8 bg-accent-surface text-accent-label px-3 py-1.5"
            onclick={save}
          >
            Apply to run
          </button>
        </div>
      </div>
    {:else}
      <button
        class="flex items-center gap-2 py-1 text-content-secondary enabled:hover:text-accent-label text-start"
        disabled={!active}
        aria-label={'Team autonomy · ' + levels[policy.level].name}
        onclick={() => {
          draft = { ...policy };
          editing = true;
          error = false;
        }}
      >
        <Icon name="branch" size={15} />{levels[policy.level].name}
        {#if active}<span class="ms-auto text-accent-label">Change</span>{/if}
      </button>
    {/if}
    {#if changes.length}
      <details>
        <summary class="cursor-pointer text-accent-label font-medium">
          Plan history · {changes.length}
        </summary>
        <ol class="grid mt-2 gap-2 break-words">
          {#each changes.toReversed() as c (c.id)}
            <li class="border-s-2 border-border-subtle ps-2.5 grid gap-1 wrap-anywhere">
              <span class="text-content-muted">
                {c.who} · {new Date(c.at).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit'
                })}
              </span>
              <strong>{c.summary}</strong>
              <span class="text-content-secondary">{c.reason}</span>
              {#if c.outcome !== 'policy'}<span class="text-content-muted">
                  {c.outcome === 'applied'
                    ? c.automatic
                      ? 'Automatic'
                      : 'Approved'
                    : c.outcome === 'declined'
                      ? 'Declined'
                      : 'Plan changed before approval'}
                </span>{/if}
              {#if c.before && c.after}
                <details>
                  <summary class="cursor-pointer text-accent-label">See changes</summary>
                  <p class="mt-2 font-medium">Before</p>
                  {c.before.join(' → ')}
                  <p class="mt-2 font-medium">After</p>
                  {c.after.join(' → ')}
                </details>
              {/if}
            </li>
          {/each}
        </ol>
      </details>
    {/if}
  </div>
{/if}
