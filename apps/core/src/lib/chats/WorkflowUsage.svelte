<script lang="ts">
  import type { TokenReport } from '#lib/server/ai/usage.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import { formatDuration, formatShare } from '#lib/ui/format.ts';
  import type { Count, Row } from '#lib/usage/report.ts';
  import TokenCount from '#lib/usage/TokenCount.svelte';
  import { workflowCard } from '#lib/usage/workflow-card.ts';

  let { usage }: { usage: TokenReport['workflowUsage'] } = $props();
  let lens = $state<keyof typeof usage>('By Workflow');
  const groups = $derived(usage[lens]);
  const top = $derived(Math.max(1, groups[0]?.tokens ?? 0));
</script>

{#snippet amount(value: number | null, row?: Row, of?: Count)}
  <span class="font-medium text-content-primary"><TokenCount {value} {row} {of} /></span>
{/snippet}

<section class="card p-5 md:p-6 tabular-nums" aria-label="Workflow usage">
  <div class="flex items-center justify-between flex-wrap gap-2 mb-3">
    <h2 class="text-heading font-semibold">Workflow usage</h2>
    <Dropdown
      size="sm"
      bind:value={lens}
      label="Group usage by"
      options={Object.keys(usage).map((label) => ({ value: label, label }))}
    />
  </div>
  <div class="flex flex-wrap gap-4 text-caption text-content-secondary mb-2">
    <span class="flex items-center gap-1.5">
      <span class="size-2 rounded-full bg-accent-label"></span>Initial
    </span>
    <span class="flex items-center gap-1.5">
      <span class="size-2 rounded-full bg-status-caution"></span>Rework
    </span>
  </div>
  {#key lens}
    {#each groups as group (group.key)}
      {const card = $derived(workflowCard(group))}
      <details class="group border-b border-border-subtle last:border-0">
        <summary
          class="grid gap-2 cursor-pointer list-none rounded-8 py-3.5 hover:bg-surface-card-hover focus-visible:-outline-offset-2"
        >
          <div class="flex items-center gap-x-3 gap-y-2 flex-wrap">
            <Icon
              name="chevron-right"
              class="shrink-0 group-open:rotate-90 text-content-secondary"
              size={15}
            />
            <div class="flex min-w-0 flex-1 basis-44 items-center gap-2">
              {#if lens === 'By Agent' && group.face}
                <AgentFace agent={group.face} size={26} />
              {/if}
              <div class="min-w-0 wrap-anywhere">
                <h3 class="font-semibold text-body">{group.name}</h3>
                {#if lens === 'By Agent' && group.face}
                  <span class="text-caption text-content-secondary">
                    {group.face.role}{group.face.removed ? ' · Removed' : ''}
                  </span>
                {/if}
              </div>
            </div>
            <div class="ms-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-small">
              {#if card.counted}
                <span class="text-caption text-content-muted">{card.counted}</span>
              {/if}
              <strong>
                <TokenCount value={card.row.tokens} />{card.row.tokens === null ? '' : ' tokens'}
              </strong>
              <span class="min-w-15 text-end text-content-secondary">
                {formatDuration(group.duration)}
              </span>
              <span
                class="min-w-23 text-center text-caption rounded-full px-2 py-1 {group.tokens > 0 &&
                group.rework >= group.tokens * 0.3
                  ? 'bg-status-caution-surface text-status-caution-label'
                  : 'bg-surface-inset text-content-secondary'}"
              >
                {#if card.rework === null}<TokenCount value={null} />{:else}{formatShare(
                    card.rework,
                    group.tokens
                  )}{/if} rework
              </span>
            </div>
          </div>
          <div class="ms-7 h-1.5 rounded-full bg-surface-inset overflow-hidden flex">
            <span
              class="bg-accent-label"
              style:inline-size={(100 * (group.tokens - group.rework)) / top + '%'}
            ></span>
            <span class="bg-status-caution" style:inline-size={(100 * group.rework) / top + '%'}
            ></span>
          </div>
        </summary>
        <div
          class="stats mb-4 grid gap-4 rounded-10 bg-surface-sunken p-4 text-caption text-content-secondary wrap-anywhere"
        >
          <div class="space-y-1">
            <h4 class="font-semibold text-content-primary">Runs &amp; tasks</h4>
            <p>
              {group.runs}
              {group.runs === 1 ? 'run' : 'runs'} · {group.tasks}
              {group.tasks === 1 ? 'task' : 'tasks'}
            </p>
            <p>{@render amount(card.perRun)} per run</p>
            {#if group.tasks}<p>
                {@render amount(card.perTask)} per task
              </p>{/if}
          </div>
          <div class="space-y-1">
            <h4 class="font-semibold text-content-primary">
              Token mix{card.hit === null ? '' : ' · ' + card.hit + '% cached'}
            </h4>
            {#each card.parts as part}<p>
                {@render amount(part.value, card.row, part.of)}
                {part.label.toLowerCase()}
              </p>{/each}
          </div>
          <div class="space-y-1">
            <h4 class="font-semibold text-content-primary">Time &amp; rework</h4>
            <p>
              {formatDuration(group.duration - group.reworkMs)} initial · {@render amount(
                card.initial
              )}
            </p>
            <p>{formatDuration(group.reworkMs)} rework · {@render amount(card.rework)}</p>
            {#if card.row.tokens}<p>Most tokens in {group.top}</p>{/if}
          </div>
          <div>
            <h4 class="font-semibold text-content-primary mb-2">Models</h4>
            <div class="flex flex-wrap gap-1.5">
              {#each group.models as model}<span class="rounded-6 px-2 py-1 bg-surface-inset">
                  {model}
                </span>{/each}
            </div>
          </div>
        </div>
      </details>
    {/each}
  {/key}
</section>

<style>
  .stats {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
  }
  summary::-webkit-details-marker {
    display: none;
  }
</style>
