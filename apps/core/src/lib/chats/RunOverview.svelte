<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import { AI_NAME } from './progress.ts';
  import type { Details, Ticket } from './workflow-activity.ts';
  import { teamRows } from './team-feed.ts';
  import { pathLayers } from './workflow-paths.ts';
  import type { TeamLibrary } from './team.ts';

  let {
    ticket,
    details,
    library,
    pending
  }: {
    ticket: Ticket;
    details: Details;
    library?: TeamLibrary;
    pending: ReadonlySet<string>;
  } = $props();
  const roster = $derived([...(library?.agents ?? []), ...(library?.removed ?? [])]);
  const rows = $derived(teamRows(details, ticket, pending, roster));
  const groups = $derived(rows[0]?.dependsOn ? pathLayers(rows) : rows.map((row) => [row]));
  const completed = $derived(rows.filter((r) => r.done).length);
</script>

<section class="@container grid gap-3 min-w-0" aria-label="Workflow progress">
  <div class="flex items-baseline justify-between gap-2">
    <h3 class="font-display font-semibold">Workflow progress</h3>
    <span class="text-small text-content-secondary tabular-nums">
      {completed} of {rows.length} complete
    </span>
  </div>
  <div class="flex gap-1" aria-hidden="true">
    {#each rows as row (row.id)}
      <span
        class="flex-1 h-1 rounded-full {row.done
          ? 'bg-status-success'
          : row.needs
            ? 'bg-status-caution'
            : row.live
              ? 'bg-accent'
              : 'bg-border-control'}"
      ></span>
    {/each}
  </div>
  <ol
    class="grid min-w-0 grid-cols-1 rounded-14 border border-border-subtle bg-surface-card overflow-hidden divide-y divide-border-subtle"
    aria-label="Stage progress"
  >
    {#each groups as group (group[0].id)}
      <li>
        {#if group.length > 1}
          <div
            class="flex items-center gap-2 px-3 py-2 text-caption font-semibold text-content-secondary bg-surface-inset"
          >
            <Icon name="layers" size={15} />{group.length} parallel steps
            <span class="ms-auto font-normal">{group.filter((r) => r.done).length} complete</span>
          </div>
        {/if}
        {#each group as row (row.id)}
          {#snippet content()}
            <span
              class="text-caption text-center tabular-nums font-semibold text-content-secondary"
            >
              {row.number}
            </span>
            {#if row.spec}<WorkerIdentity spec={row.spec} iconOnly size={30} />{:else}<AgentFace
                agent={row.agent}
                size={30}
              />{/if}
            <span class="min-w-0">
              <strong class="block font-semibold wrap-anywhere">{row.title}</strong>
              <span class="block truncate text-caption text-content-secondary">
                {row.spec ? AI_NAME[row.spec.provider] : row.agent.name}{row.count > 1
                  ? ' +' + (row.count - 1)
                  : ''}
              </span>
            </span>
            <span class="flex items-center gap-1.5 text-caption font-medium {row.tone} status">
              {#if row.done}<Icon name="check" size={14} />{:else if row.live || row.needs}<span
                  class="size-1.5 rounded-full bg-current"
                ></span>{/if}
              {row.status}
            </span>
            {#if row.href}<Icon name="chevron-right" class="text-content-muted" size={14} />{/if}
          {/snippet}
          {const style = $derived(
            'step grid items-center gap-x-2.5 px-3 py-2.5 text-small ' +
              (row.live ? 'bg-accent-surface' : '')
          )}
          {#if row.href}
            <a
              href={row.href}
              class="{style} hover:bg-surface-card-hover focus-visible:-outline-offset-2"
              title="Open worker chat"
            >
              {@render content()}
            </a>
          {:else}<div class={style}>{@render content()}</div>{/if}
        {/each}
      </li>
    {/each}
  </ol>
</section>

<style>
  .step {
    grid-template-columns: 1.5rem 1.875rem minmax(0, 1fr) auto 0.875rem;
  }
  .step + .step {
    border-block-start: 1px solid var(--color-border-subtle);
  }
  @container (max-width: 25rem) {
    .step {
      grid-template-columns: 1.25rem 1.875rem minmax(0, 1fr) 0.875rem;
      padding-inline: 0.5rem;
      gap: 0.25rem 0.5rem;
    }
    .status {
      grid-column: 3;
      grid-row: 2;
    }
  }
</style>
