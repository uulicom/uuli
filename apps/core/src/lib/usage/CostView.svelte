<script lang="ts">
  import type { Snippet } from 'svelte';
  import { clock, dateWords, dayOf } from '@uuli/contract';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import { formatCompactTokens as compact, formatShare } from '#lib/ui/format.ts';
  import {
    COST_LENSES,
    estimateWords,
    gaps,
    incomplete,
    lastShown,
    money,
    moneyRange,
    priceable,
    priceableTokens,
    priceNotes,
    sourceKey,
    sourceName,
    usedSources,
    type CostLens,
    type CostReport,
    type Costs
  } from './cost.ts';
  import { coverageNote, hourly, providerStyle } from './report.ts';

  /** The Cost tab: an estimate at API prices, what it leaves out, and costs agents reported. */
  let {
    report,
    lens = $bindable('Models'),
    updates
  }: {
    report: CostReport;
    lens?: CostLens;
    /** The price update switch, beside what the prices are and where they come from. */
    updates?: Snippet;
  } = $props();

  const totals = $derived(report.totals);
  const able = $derived(priceable(totals));
  const ableTokens = $derived(priceableTokens(totals));
  const missing = $derived(gaps(totals));
  const note = $derived(coverageNote({ coverage: report.coverage, views: [report] }));
  const peak = $derived(Math.max(0, ...report.buckets.map((b) => b.high)));
  const sources = $derived(usedSources(report));
  const notes = $derived(priceNotes(report));
  const PARTS = [
    ['input', 'Fresh input'],
    ['cacheRead', 'Cache reads'],
    ['cacheWrite', 'Cache writes'],
    ['output', 'Output']
  ] as const;

  const requests = (n: number) => n.toLocaleString() + (n === 1 ? ' request' : ' requests');
  const day = (iso: string) => dateWords(iso);
  const when = (at: number) =>
    dateWords(dayOf(at)) + (hourly(report) ? ' · ' + clock(new Date(at)) : '');
  const covered = (c: Costs) =>
    !priceable(c)
      ? requests(c.requests) + ' on this computer'
      : c.priced === c.requests
        ? requests(c.requests)
        : c.priced.toLocaleString() + ' of ' + requests(priceable(c)) + ' priced';
  const bar = (b: CostReport['buckets'][number]) =>
    when(b.at) +
    ', ' +
    (b.requests ? (estimateWords(b) ?? 'No estimate') + ', ' + covered(b) : 'No requests');
</script>

{#snippet estimate(c: Costs)}
  {#if c.priced}{estimateWords(c)?.replace(' to ', '\u00a0to ')}{:else}<span
      class="text-content-muted"
    >
      {priceable(c) ? 'Unknown' : 'No API price'}
    </span>{/if}
{/snippet}

<div data-cost class="grid gap-5 tabular-nums">
  <section class="card grid gap-5 p-5 md:p-6" aria-label="Estimated API cost">
    <div class="flex flex-wrap items-start justify-between gap-x-7 gap-y-4">
      <div class="min-w-0">
        <h2 class="text-small text-content-secondary">Estimated API cost</h2>
        <p class="text-title font-display font-bold wrap-anywhere">
          {estimateWords(totals) ?? (totals.requests ? 'Unknown' : money(0))}
        </p>
        <p class="text-small text-content-secondary">An estimate in US dollars, not a bill.</p>
      </div>
      {#if able}
        <dl class="flex flex-wrap gap-x-7 gap-y-3">
          <div>
            <dt class="text-caption text-content-secondary">Requests priced</dt>
            <dd class="text-heading font-semibold">{formatShare(totals.priced, able)}</dd>
            <dd class="text-caption text-content-secondary">
              {totals.priced.toLocaleString()} of {requests(able)}
            </dd>
          </div>
          {#if ableTokens}
            <div>
              <dt class="text-caption text-content-secondary">Reported tokens priced</dt>
              <dd class="text-heading font-semibold">
                {totals.unsureTokens ? 'At least ' : ''}{formatShare(
                  totals.pricedTokens,
                  ableTokens
                )}
              </dd>
              <dd class="text-caption text-content-secondary">
                {compact(totals.pricedTokens)} of {totals.unsureTokens ? 'up to ' : ''}{compact(
                  ableTokens
                )}
              </dd>
            </div>
          {/if}
        </dl>
      {/if}
    </div>

    {#if totals.priced}
      <div class="grid gap-1">
        <div class="bars" role="group" aria-label="Estimated cost over time">
          {#each report.buckets as b (b.at)}
            <div class="column" role="img" aria-label={bar(b)} title={bar(b)}>
              <span class="high" style:block-size={peak ? (100 * b.high) / peak + '%' : '0'}>
                <span class="low" style:block-size={b.high ? (100 * b.low) / b.high + '%' : '0'}
                ></span>
              </span>
            </div>
          {/each}
        </div>
        <div class="text-caption text-content-muted flex justify-between gap-4">
          <span>{when(report.buckets[0].at)}</span>
          <span>{when(lastShown(report))}</span>
        </div>
      </div>
      <dl class="parts border-border-subtle grid gap-x-7 gap-y-3 border-t pt-4">
        {#each PARTS as [id, label] (id)}
          <div>
            <dt class="text-caption text-content-secondary">{label}</dt>
            <dd class="text-body font-semibold">{moneyRange(totals.parts[id])}</dd>
          </div>
        {/each}
      </dl>
    {:else}
      <p class="text-body text-content-secondary py-6 text-center">
        {totals.requests
          ? 'Uuli can’t price these requests, so it does not guess.'
          : 'No AI requests are saved for this period.'}
      </p>
    {/if}
    {#if note}
      <p class="text-caption text-content-secondary">{note}</p>
    {/if}
    {#if totals.high > totals.low}
      <p class="text-caption text-content-secondary">
        The range covers what the token counts leave open: how many tokens were written to a cache
        and for how long, and whether a long request used long-prompt prices. The faded part of a
        bar is the high end.
      </p>
    {/if}
  </section>

  {#if missing.length}
    <section class="card grid gap-3 p-5 md:p-6" aria-label="Not in the estimate">
      <h2 class="text-heading font-semibold">Not in the estimate</h2>
      <ul class="text-body divide-border-subtle divide-y">
        {#each missing as gap (gap.why)}
          <li class="flex flex-wrap justify-between gap-x-4 py-2">
            <span>{gap.text}</span>
            <span class="text-content-secondary">{requests(gap.requests)}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if totals.requests}
    <section class="card grid gap-4 p-5 md:p-6" aria-label="Estimate breakdown">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-heading font-semibold">Breakdown</h2>
        <div class="flex flex-wrap gap-1.5" role="group" aria-label="Group the estimate by">
          {#each COST_LENSES as name (name)}
            <Chip pressed={lens === name} onclick={() => (lens = name)}>{name}</Chip>
          {/each}
        </div>
      </div>
      <table class="text-small text-content-secondary w-full">
        <thead class="text-caption">
          <tr>
            <th scope="col" class="text-start font-medium">{lens.slice(0, -1)}</th>
            <th scope="col" class="text-end font-medium">Tokens</th>
            <th scope="col" class="text-end font-medium">Estimate</th>
          </tr>
        </thead>
        <tbody>
          {#each report.groups[lens] as row (JSON.stringify([row.provider, row.name]))}
            {const mark = $derived(row.provider ? providerStyle(row.provider).mark : undefined)}
            <tr>
              <th scope="row" class="text-start font-normal">
                <div class="flex items-center gap-2">
                  {#if mark}<span aria-hidden="true" class="inline-flex">
                      <ProviderMark id={mark} size={16} />
                    </span>{/if}
                  <div class="min-w-0">
                    <span class="text-content-primary font-medium wrap-anywhere">
                      {row.name ?? 'Model not recorded'}
                    </span>
                    <span class="text-caption text-content-muted block">
                      {lens === 'Models' ? row.provider + ' · ' : ''}{covered(row)}
                    </span>
                  </div>
                </div>
              </th>
              <td class="text-end">
                {row.unsureTokens ? 'up to ' : ''}{row.tokens ? compact(row.tokens) : '–'}
              </td>
              <td class="text-content-primary text-end font-semibold">{@render estimate(row)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if totals.priced && incomplete(totals)}
        <p class="text-caption text-content-muted">
          A plus means some requests or tokens are left out, because they have no price or no count
          Uuli can trust. The full figure may be higher.
        </p>
      {/if}
    </section>
  {/if}

  <section class="card grid gap-2 p-5 md:p-6" aria-label="Reported and billed costs">
    <h2 class="text-heading font-semibold">Reported and billed costs</h2>
    {#if totals.reported.requests}
      <p class="text-body">
        Your agents reported <strong>{money(totals.reported.usd)}</strong> for {requests(
          totals.reported.requests
        )}. This is their own figure and is not part of the estimate.
      </p>
    {:else}
      <p class="text-body">No agent reported a cost in this period.</p>
    {/if}
    <p class="text-small text-content-secondary">
      Uuli can’t see your bills. If you pay for a plan, its price stays the same whatever this
      estimate says.
    </p>
  </section>

  {@render updates?.()}

  <div class="text-caption text-content-muted grid gap-1">
    <p>
      Estimates use standard prices for the model you chose. They leave out taxes, discounts, faster
      service and fees for tools such as web search.
    </p>
    {#if sources.length}
      <p>
        Prices from
        {#each sources as s, i (sourceKey(s))}{i ? ', ' : ''}<a
            class="text-accent-label wrap-anywhere"
            href={s.url}
            target="_blank"
            rel="noreferrer"
          >
            {sourceName(s.url)}
          </a>, checked {day(s.checked)}{/each}.
      </p>
    {/if}
    {#each notes as n (n.note)}
      <p>{n.names}: {n.note}</p>
    {/each}
  </div>
</div>

<style>
  .bars {
    display: flex;
    gap: 3px;
    block-size: 7rem;
    border-block-end: 1px solid var(--color-border-subtle);
  }
  .column {
    display: flex;
    flex: 1;
    align-items: end;
    justify-content: center;
    min-inline-size: 0;
  }
  .column:hover {
    background: var(--color-accent-surface);
  }
  .high {
    display: flex;
    align-items: end;
    inline-size: min(70%, 3rem);
    overflow: hidden;
    border-start-start-radius: 0.25rem;
    border-start-end-radius: 0.25rem;
    background: var(--color-accent-line);
  }
  .low {
    inline-size: 100%;
    background: var(--color-accent);
  }
  .parts {
    grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  }
  th,
  td {
    padding-block: 0.6rem;
    padding-inline: 0.5rem;
    border-block-end: 1px solid var(--color-border-subtle);
  }
  tbody tr:last-child :is(th, td) {
    border-block-end: 0;
  }
</style>
