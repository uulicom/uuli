<script lang="ts">
  import { dateWords } from '@uuli/contract';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { formatShare } from '#lib/ui/format.ts';
  import UsageBreakdown from './UsageBreakdown.svelte';
  import UsageChart from './UsageChart.svelte';
  import {
    ALL,
    change,
    coverageNote,
    earlierNote,
    listed,
    viewRow,
    type Counts,
    type Lens,
    type UsageReport
  } from './report.ts';

  /** The Tokens tab: the total, the chart, who used it, and the largest requests. */
  let {
    report,
    provider = $bindable(ALL),
    lens = $bindable('Providers')
  }: { report: UsageReport; provider?: string; lens?: Lens } = $props();

  const view = $derived(report.views.find((v) => v.name === provider) ?? report.views[0]);
  const totals = $derived(view.totals);
  // Keep the selected provider available when a shorter period has no requests.
  const choices = $derived(
    report.views.filter((v, i) => !i || listed(report, v.totals, v.previous) || v.name === provider)
  );
  // No requests carry this agent's name now, but some carry none.
  const unnamed = $derived(!totals.requests && viewRow(report, view).tokens === null);
  const delta = $derived(change(report, view));
  const earlier = $derived(earlierNote(report, view));
  const note = $derived(coverageNote(report));

  const fmt = (n: number) => n.toLocaleString();
  const requests = (n: number) => fmt(n) + (n === 1 ? ' request' : ' requests');
  const split = (n: number | null, m: number | null) =>
    [n === null ? '' : fmt(n) + ' in', m === null ? '' : fmt(m) + ' out']
      .filter(Boolean)
      .join(' · ') || 'No breakdown';
  function missing(b: Counts) {
    const completed = b.requests - b.reported - b.failedWithoutCount;
    return [
      completed && fmt(completed) + ' completed',
      b.failedWithoutCount && fmt(b.failedWithoutCount) + ' failed'
    ]
      .filter(Boolean)
      .join(' · ');
  }
</script>

{#snippet metric(title: string, value: string, note = '')}
  <div>
    <dt class="text-caption text-content-secondary">{title}</dt>
    <dd class="text-heading font-semibold">{value}</dd>
    {#if note}<dd class="text-caption text-content-secondary">{note}</dd>{/if}
  </div>
{/snippet}

<div data-usage class="grid gap-5 tabular-nums">
  <section class="card hero grid gap-5 p-5 md:p-6" aria-label="Tokens over time">
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 class="text-small text-content-secondary">Reported tokens</h2>
        <p class="text-display font-display font-bold">
          {totals.reported
            ? fmt(totals.tokens)
            : totals.requests
              ? 'No counts'
              : unnamed
                ? 'Not known'
                : '0'}
        </p>
        {#if delta}
          <p class="text-small text-content-secondary flex items-center gap-1">
            {#if delta.way === 'up' || delta.way === 'down'}
              <span class={delta.way === 'up' ? '-rotate-90' : 'rotate-90'}>
                <Icon name="chevron-right" size={12} />
              </span>
            {/if}
            {delta.text}
          </p>
          {#if earlier}<p class="text-caption text-content-muted">{earlier}</p>{/if}
        {/if}
      </div>
      <div class="flex flex-wrap items-start gap-x-7 gap-y-3">
        <dl class="flex flex-wrap gap-x-7 gap-y-3">
          {#if totals.reported}
            {@render metric('Input', totals.inputReports ? fmt(totals.input) : 'Unknown')}
            {@render metric('Output', totals.outputReports ? fmt(totals.output) : 'Unknown')}
            {#if totals.unsplit}{@render metric('Unsplit', fmt(totals.unsplit))}{/if}
          {/if}
          {#if totals.requests}
            {@render metric(
              'Coverage',
              formatShare(totals.reported, totals.requests),
              fmt(totals.reported) + ' of ' + requests(totals.requests)
            )}
          {/if}
        </dl>
        {#if choices.length > 1}
          <Dropdown
            label="Provider"
            bind:value={provider}
            options={choices.map((v) => ({ value: v.name, label: v.name }))}
          />
        {/if}
      </div>
    </div>
    {#if totals.tokens}
      <UsageChart {report} {view} />
    {:else}
      <p class="text-body text-content-secondary py-10 text-center">
        {unnamed
          ? 'Some AI requests have no agent recorded, so they may be this one’s.'
          : !totals.requests
            ? report.period === 'custom'
              ? 'No AI requests are saved for these days.'
              : 'No AI requests in this period. Usage will appear here after your next request.'
            : totals.reported
              ? 'Your AI reported zero tokens in this period.'
              : 'No token counts were saved for these requests.'}
      </p>
    {/if}
    {#if note}
      <p class="text-caption text-content-secondary">{note}</p>
    {/if}
    {#if totals.unsplit}
      <p class="text-caption text-content-secondary">
        Unsplit tokens have no input or output breakdown.
      </p>
    {/if}
    {#if totals.reported < totals.requests}
      <details class="text-small text-content-secondary border-border-subtle border-t pt-3">
        <summary class="hover:text-content-primary cursor-pointer">
          {requests(totals.requests - totals.reported)} without counts · {missing(totals)}
        </summary>
        <p class="text-caption mt-2">
          Older versions of Uuli didn’t save Codex counts. A request can also end without a usage
          report. Totals and percentages include only recorded tokens.
        </p>
        <ul class="mt-3 grid gap-2">
          {#each view.features.filter((f) => f.reported < f.requests) as f (f.name)}
            <li class="flex flex-wrap justify-between gap-x-4">
              <span>{f.name}</span>
              <span>{missing(f)}</span>
            </li>
          {/each}
        </ul>
      </details>
    {/if}
  </section>

  {#if listed(report, totals, view.previous)}
    <UsageBreakdown {report} {view} bind:lens onprovider={(name) => (provider = name)} />
  {/if}
  {#if view.largest.length}
    <section class="card p-5 md:p-6">
      <h2 class="text-heading font-semibold">Largest requests</h2>
      <ol class="divide-border-subtle mt-2 divide-y">
        {#each view.largest as r, i (i)}
          <li class="text-body flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
            <div class="min-w-0">
              <p>{r.feature}</p>
              <p class="text-caption text-content-secondary wrap-anywhere">
                {[r.provider, r.model, dateWords(new Date(r.at))].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div class="ms-auto text-end">
              <strong>{fmt(r.tokens)}</strong>
              <p class="text-caption text-content-secondary">{split(r.input, r.output)}</p>
            </div>
          </li>
        {/each}
      </ol>
    </section>
  {/if}
</div>

<style>
  .hero {
    background:
      radial-gradient(ellipse at 10% 0%, var(--color-accent-surface), transparent 60%),
      var(--color-surface-card);
  }
</style>
