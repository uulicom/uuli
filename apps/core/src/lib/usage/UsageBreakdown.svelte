<script lang="ts">
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import { formatShare } from '#lib/ui/format.ts';
  import {
    ALL,
    breakdown,
    comparesRows,
    earlierWhen,
    goneNote,
    LENSES,
    providerStyle,
    rowChange,
    sortRows,
    viewRow,
    type Count,
    type Lens,
    type Row,
    type SortKey,
    type UsageReport,
    type UsageView
  } from './report.ts';
  import TokenCount from './TokenCount.svelte';

  /** Who and what used the tokens. Opening a provider narrows the whole page to it. */
  let {
    report,
    view,
    lens = $bindable('Providers'),
    onprovider
  }: {
    report: UsageReport;
    view: UsageView;
    lens?: Lens;
    onprovider: (name: string) => void;
  } = $props();

  let sort = $state<SortKey>('tokens');
  let down = $state(true);
  const found = $derived(breakdown(report, view, lens));
  const rows = $derived(sortRows(found.rows, sort, down));
  const all = $derived(viewRow(report, view, 'all', 'All'));
  const compares = $derived(comparesRows(report, found.rows));
  const noAgent = $derived(
    found.rows.some((r) => r.unsure?.lacks.includes('agent') && (r.unsure.now || r.unsure.before))
  );
  const columns: { key: Count; label: string }[] = [
    { key: 'input', label: 'Input' },
    { key: 'output', label: 'Output' },
    { key: 'cacheRead', label: 'Cache reads' },
    { key: 'cacheWrite', label: 'Cache writes' }
  ];
  function by(key: SortKey) {
    down = sort === key ? !down : key !== 'name';
    sort = key;
  }
  const order = (key: SortKey) =>
    sort === key ? (down ? ('descending' as const) : ('ascending' as const)) : undefined;
</script>

{#snippet head(key: SortKey, label: string)}
  <th scope="col" aria-sort={order(key)} class={key === 'name' ? 'name text-start' : 'text-end'}>
    <button
      type="button"
      class="hover:text-content-primary inline-flex items-center gap-1 rounded-6 py-1 font-medium whitespace-nowrap {key ===
      'name'
        ? ''
        : 'flex-row-reverse'} {sort === key ? 'text-content-primary' : ''}"
      onclick={() => by(key)}
    >
      {label}
      <span class={['arrow', { on: sort === key, up: sort === key && !down }]}>
        <Icon name="chevron-right" size={11} />
      </span>
    </button>
  </th>
{/snippet}

{#snippet amount(row: Row, key: Count, strong = false)}
  <td class="text-end {strong ? 'text-content-primary font-semibold' : ''}">
    <TokenCount value={row[key]} {row} of={key} />
  </td>
{/snippet}

{#snippet cells(row: Row)}
  {@render amount(row, 'tokens', true)}
  <td class="text-end">
    {row.tokens === null ? '–' : formatShare(row.tokens, view.totals.tokens)}
  </td>
  {#if compares}
    {const moved = $derived(rowChange(report, row))}
    <td class="text-end whitespace-nowrap" title={moved.text}>
      <span aria-hidden="true">{moved.short}</span><span class="sr-only">{moved.text}</span>
    </td>
  {/if}
  {#each columns as c (c.key)}{@render amount(row, c.key)}{/each}
{/snippet}

<section class="card grid gap-4 p-5 md:p-6" aria-label="Breakdown">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h2 class="text-heading font-semibold">Breakdown</h2>
    <div class="flex flex-wrap gap-1.5" role="group" aria-label="Group tokens by">
      {#each LENSES as name (name)}
        <Chip pressed={lens === name} onclick={() => (lens = name)}>{name}</Chip>
      {/each}
    </div>
  </div>
  {#if found.why}
    <p class="text-body text-content-secondary py-6 text-center">
      {found.why}
      {#if view.name !== ALL && (lens === 'Workflows' || lens === 'Agents')}
        <button type="button" class="text-accent-label" onclick={() => onprovider(ALL)}>
          Show all providers
        </button>
      {/if}
    </p>
  {:else}
    <!-- A narrow window scrolls the numbers and keeps the names in place. `relative` holds the
         screen reader text inside, or it would widen the whole page. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="relative overflow-x-auto"
      role="region"
      aria-label={lens + ' breakdown'}
      tabindex="0"
    >
      <table class="text-small text-content-secondary w-full tabular-nums">
        <thead class="text-caption">
          <tr>
            {@render head('name', lens.slice(0, -1))}
            {@render head('tokens', 'Total')}
            <th scope="col" class="text-end font-medium">Share</th>
            {#if compares}<th scope="col" class="text-end font-medium">Change</th>{/if}
            {#each columns as c (c.key)}{@render head(c.key, c.label)}{/each}
          </tr>
        </thead>
        <tbody>
          {#each rows as row (row.key)}
            {const mark = $derived(row.provider ? providerStyle(row.provider).mark : undefined)}
            <tr>
              <th scope="row" class="name text-start font-normal">
                <div class="flex items-center gap-2">
                  {#if row.face}<AgentFace agent={row.face} size={24} />
                  {:else if mark}<span aria-hidden="true" class="inline-flex">
                      <ProviderMark id={mark} size={16} />
                    </span>{/if}
                  <div class="min-w-0">
                    {#if lens === 'Providers' && view.name === ALL}
                      <button
                        type="button"
                        class="text-content-primary hover:text-accent-label rounded-6 font-medium"
                        title={'Show only ' + row.name}
                        onclick={() => {
                          onprovider(row.name);
                          lens = 'Models';
                        }}
                      >
                        {row.name}
                      </button>
                    {:else}
                      <span
                        class="wrap-anywhere {row.rest ? '' : 'text-content-primary font-medium'}"
                      >
                        {row.name}
                      </span>
                    {/if}
                    <span class="text-caption text-content-muted block">
                      {[
                        row.note,
                        goneNote(row) ??
                          (row.reported !== undefined && row.reported < row.requests
                            ? row.reported.toLocaleString() +
                              ' of ' +
                              row.requests.toLocaleString() +
                              ' counted'
                            : row.requests.toLocaleString() +
                              (row.requests === 1 ? ' request' : ' requests')),
                        row.rework && row.tokens && formatShare(row.rework, row.tokens) + ' rework'
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                </div>
              </th>
              {@render cells(row)}
            </tr>
          {/each}
        </tbody>
        <tfoot>
          <tr class="text-content-primary">
            <th scope="row" class="name text-start font-semibold">All</th>
            {@render cells(all)}
          </tr>
        </tfoot>
      </table>
    </div>
    <p class="text-caption text-content-muted">
      Cache reads and writes are part of input. A dash means none was reported. A plus means only
      some requests reported it.
      {#if compares}
        Change compares each total with {earlierWhen(report)}. A dash there means the change is not
        known. A ~ means some requests had no count{lens === 'Models' ? ' or no model' : ''}{noAgent
          ? ' or no agent'
          : ''}.
      {/if}
    </p>
  {/if}
</section>

<style>
  th,
  td {
    padding-block: 0.6rem;
    padding-inline: 0.75rem;
    border-block-end: 1px solid var(--color-border-subtle);
  }
  thead th {
    padding-block: 0.25rem;
  }
  tfoot :is(th, td) {
    border-block-end: 0;
    background: var(--color-accent-surface);
  }
  tfoot td:first-of-type {
    color: var(--color-accent-label);
  }
  .name {
    position: sticky;
    inset-inline-start: 0;
    min-inline-size: 9rem;
    background: var(--color-surface-card);
  }
  tfoot .name {
    /* The tint is see-through. Keep the card under it so scrolled numbers do not show. */
    background:
      linear-gradient(var(--color-accent-surface), var(--color-accent-surface)),
      var(--color-surface-card);
  }
  .arrow {
    opacity: 0;
    transform: rotate(90deg);
  }
  .arrow.on {
    opacity: 1;
  }
  .arrow.up {
    transform: rotate(-90deg);
  }
  button:is(:hover, :focus-visible) .arrow:not(.on) {
    opacity: 0.5;
  }
</style>
