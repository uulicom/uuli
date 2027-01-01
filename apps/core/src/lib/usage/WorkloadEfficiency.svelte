<script lang="ts">
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import { combine, measures, type Measure } from './efficiency.ts';
  import type { UsageReport } from './report.ts';

  /** How much workflow work was rework, came from the cache, and went to each task. */
  let { usage }: { usage: UsageReport['workflowUsage'] } = $props();

  const SHOWN = 6;
  let lens = $state<keyof UsageReport['workflowUsage']>('By Workflow');
  let every = $state(false);
  // Always the workflows, so the totals hold still when the table changes.
  const total = $derived(combine(usage['By Workflow']));
  const groups = $derived(usage[lens]);
  const shown = $derived(every ? groups : groups.slice(0, SHOWN));
</script>

{#snippet value(m: Measure)}
  {#if m.value === null}
    <span class="text-content-muted" aria-hidden="true">–</span>
    <span class="sr-only">Not measured</span>
  {:else}{m.value}{/if}
{/snippet}

<section class="card grid gap-5 p-5 tabular-nums md:p-6" aria-label="Workload efficiency">
  <div>
    <h2 class="text-heading font-semibold">Workload efficiency</h2>
    <p class="text-small text-content-secondary">
      How much of your workflows’ work was rework or came from the cache.
    </p>
  </div>
  {#if !total}
    <p class="text-body text-content-secondary">This report has no efficiency measurements.</p>
  {:else}
    <dl class="totals grid gap-x-7 gap-y-4">
      {#each measures(total) as m (m.id)}
        <div>
          <dt class="text-caption text-content-secondary">{m.label}</dt>
          <dd class="text-heading font-semibold">{@render value(m)}</dd>
          <dd class="text-caption text-content-secondary">{m.coverage}</dd>
        </div>
      {/each}
    </dl>
    <div class="grid gap-3">
      <div>
        <Segmented
          label="Compare efficiency by"
          options={[
            { id: 'By Workflow', label: 'Workflows' },
            { id: 'By Agent', label: 'Agents' }
          ]}
          bind:value={lens}
        />
      </div>
      <!-- `relative` holds the screen reader text inside, or it would widen the whole page. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        class="relative overflow-x-auto"
        role="region"
        aria-label="Efficiency table"
        tabindex="0"
      >
        <table class="text-small text-content-secondary w-full">
          <thead class="text-caption">
            <tr>
              <th scope="col" class="name text-start font-medium">
                {lens === 'By Workflow' ? 'Workflow' : 'Agent'}
              </th>
              {#each measures(total) as m (m.id)}
                <th scope="col" class="text-end font-medium whitespace-nowrap">{m.label}</th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each shown as group (group.key)}
              <tr>
                <th scope="row" class="name text-start font-normal">
                  <div class="flex items-center gap-2">
                    {#if lens === 'By Agent' && group.face}
                      <AgentFace agent={group.face} size={24} />
                    {/if}
                    <span class="text-content-primary min-w-0 font-medium wrap-anywhere">
                      {group.name}
                    </span>
                  </div>
                </th>
                {#if group.efficiency}
                  {#each measures(group.efficiency) as m (m.id)}
                    <td class="text-end whitespace-nowrap">
                      <span class="text-content-primary">{@render value(m)}</span>
                      {#if m.partial}
                        <span class="text-caption text-content-muted block">{m.coverage}</span>
                      {/if}
                    </td>
                  {/each}
                {:else}
                  <td colspan="4" class="text-end">Not measured</td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if groups.length > SHOWN}
        <div>
          <Button variant="quiet" size="sm" onclick={() => (every = !every)}>
            {every ? 'Show fewer' : 'Show all ' + groups.length.toLocaleString()}
          </Button>
        </div>
      {/if}
    </div>
    <p class="text-caption text-content-muted">
      A pass is one try at a task. Rework is every try after the first. Each number uses only work
      that reported what it needs. A dash means it could not be measured.
    </p>
  {/if}
</section>

<style>
  section {
    container-type: inline-size;
  }
  /* Two or four across, never three and one. */
  .totals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  @container (min-width: 36rem) {
    .totals {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  th,
  td {
    padding-block: 0.6rem;
    padding-inline: 0.75rem;
    border-block-end: 1px solid var(--color-border-subtle);
  }
  tbody tr:last-child :is(th, td) {
    border-block-end: 0;
  }
  .name {
    position: sticky;
    inset-inline-start: 0;
    min-inline-size: 9rem;
    background: var(--color-surface-card);
  }
</style>
