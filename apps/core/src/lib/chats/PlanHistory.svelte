<script lang="ts">
  import { clock } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import RunMode from './RunMode.svelte';
  import type { Ticket, Details } from './workflow-activity.ts';
  let { ticket, details }: { ticket: Ticket; details?: Details } = $props();
  const scope = $derived(details?.stages[0]?.envelope);
  const changes = $derived(details?.changes ?? []);
</script>

{#if details && ticket.managed && (scope || changes.length)}
  <div class="my-2 grid gap-2 text-caption">
    {#if scope}
      <div class="grid gap-1.5 border-b border-border-subtle pb-3 mb-1">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="inline-flex items-center font-medium gap-1.5">
            <Icon name="shield" size={15} />Team access
          </span>
          <RunMode {ticket} {scope} />
        </div>
        <span class="text-content-secondary tabular-nums">
          {scope.maxConcurrency} at once{scope.softBudget?.maxWorkers
            ? ' · ' + scope.softBudget.maxWorkers + ' total'
            : ''}{scope.softBudget?.maxMinutes
            ? ' · ' + scope.softBudget.maxMinutes + ' min'
            : ''}{scope.posture !== 'plan' && scope.allowLocalPreviews ? ' · Local previews' : ''}
        </span>
      </div>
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
                {c.who} · {clock(new Date(c.at))}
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
