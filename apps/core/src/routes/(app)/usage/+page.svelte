<script lang="ts">
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { clock, dateWords, dayOf, weekdayOf, WEEKDAYS, HOUR_MS } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { get } from '#lib/api.ts';
  import type { Period, TokenReport } from '#lib/server/ai/usage.ts';
  import Page from '#lib/ui/Page.svelte';

  type Counts = TokenReport['views'][number]['totals'];
  const periods: Period[] = ['24h', '7d', '30d'];
  const number = new Intl.NumberFormat();
  const compact = new Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 1
  });
  const time = (at: number) => clock(new Date(at));
  const day = (at: number) => dateWords(dayOf(at));
  const fmt = (n: number) => number.format(n);
  const requests = (n: number) => fmt(n) + (n === 1 ? ' request' : ' requests');
  const split = (n: number | null, m: number | null) =>
    [n === null ? '' : fmt(n) + ' in', m === null ? '' : fmt(m) + ' out']
      .filter(Boolean)
      .join(' · ') || 'No breakdown';
  function scale(max: number) {
    const quarter = Math.max(1, max / 4);
    const unit = 10 ** Math.floor(Math.log10(quarter));
    return 4 * Math.ceil((Math.ceil((quarter / unit) * 2) * unit) / 2);
  }
  const parts = ['input', 'output', 'unsplit'] as const;
  let period = $state<Period>('7d');
  let provider = $state('All providers');
  let lens = $state<keyof TokenReport['workflowUsage']>('By Workflow');
  let report = $state<TokenReport>();
  let failed = $state(false);
  let width = $state(700);
  let active = $state<number | null>(null);
  let view = $derived(
    report?.period === period ? report.views.find((v) => v.name === provider) : undefined
  );
  // Keep the selected provider available when a shorter period has no requests.
  let choices = $derived(
    report?.views.filter((v, i) => !i || v.totals.requests || v.name === provider) ?? []
  );
  let peak = $derived(scale(Math.max(...(view?.buckets.map((b) => b.tokens) ?? [0]))));
  let version = 0;
  async function refresh(next = period) {
    const id = ++version;
    if (period !== next) {
      active = null;
      period = next;
    }
    failed = false;
    try {
      const data = await get<TokenReport>('/api/usage?period=' + next);
      if (id !== version) return;
      report = data;
    } catch {
      if (id === version) failed = true;
    }
  }
  onMount(() => {
    void refresh();
    const check = () => {
      if (!document.hidden) void refresh();
    };
    const interval = setInterval(check, 60000);
    window.addEventListener('focus', check);
    return () => {
      version++;
      clearInterval(interval);
      window.removeEventListener('focus', check);
    };
  });
  function label(at: number, i: number) {
    if (period === '7d') return WEEKDAYS[weekdayOf(dayOf(at))].slice(0, 3);
    const step = period === '24h' ? (width < 340 ? 8 : width < 580 ? 6 : 3) : width < 480 ? 7 : 4;
    if (i % step) return '';
    return period === '24h' ? time(at) : day(at);
  }
  function coverage(b: Counts) {
    return b.requests === b.reported
      ? requests(b.requests)
      : fmt(b.reported) + ' of ' + requests(b.requests) + ' counted';
  }
  function missing(b: Counts) {
    const completed = b.requests - b.reported - b.failedWithoutCount;
    return [
      completed && fmt(completed) + ' completed',
      b.failedWithoutCount && fmt(b.failedWithoutCount) + ' failed'
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function details(b: Counts) {
    return (
      coverage(b) +
      (b.reported
        ? ' · ' +
          fmt(b.tokens) +
          ' tokens · ' +
          split(b.inputReports ? b.input : null, b.outputReports ? b.output : null) +
          (b.unsplit ? ' · ' + fmt(b.unsplit) + ' unsplit' : '')
        : b.requests
          ? ' · ' + missing(b)
          : '')
    );
  }
</script>

{#snippet metric(title: string, color: string, value: number | null)}
  <div>
    <div class="text-caption text-content-secondary flex items-center gap-2">
      <span class="dot {color}"></span>{title}
    </div>
    <p class="text-heading font-semibold">{value === null ? 'Unknown' : fmt(value)}</p>
  </div>
{/snippet}

<Page
  title="Token usage"
  width="wide"
  lede="See how much your AI reads and writes for each part of Uuli."
>
  {#snippet actions()}
    <div
      class="flex gap-1 rounded-full bg-surface-sunken p-1 text-small"
      role="group"
      aria-label="Time period"
    >
      {#each periods as range}
        <button
          type="button"
          class="pressable rounded-full px-4 py-1.5 font-semibold text-content-secondary hover:text-content-primary"
          aria-pressed={period === range}
          onclick={() => refresh(range)}
        >
          {range}
        </button>
      {/each}
    </div>
  {/snippet}
  {#if failed}
    <p role="alert" class="text-body">
      Couldn’t load token usage. <button
        class="pressable text-accent-label"
        onclick={() => refresh()}
      >
        Try again
      </button>
    </p>
  {/if}
  {#if view && report}
    {@const totals = view.totals}
    {#if report.workflowUsage?.[lens]?.length && provider === 'All providers'}
      <section class="grid gap-3 py-4 tabular-nums" aria-label="Workflow usage">
        <label class="font-display text-heading">
          Workflow usage
          <Dropdown
            class="ms-2 text-small"
            bind:value={lens}
            label="Group usage by"
            options={Object.keys(report.workflowUsage).map((label) => ({ value: label, label }))}
          />
        </label>
        {#each report.workflowUsage[lens] as group (group.key)}
          <details class="border-b border-border-subtle py-2 text-small">
            <summary class="cursor-pointer">
              {#if lens === 'By Agent' && group.face}<span
                  class="inline-flex items-center gap-1.5 align-middle"
                >
                  <AgentFace agent={group.face} size={22} />{group.name}<span
                    class="text-content-secondary"
                  >
                    {group.face.role}{group.face.removed ? ' · Removed' : ''}
                  </span>
                </span>{:else}{group.name}{/if} · {fmt(group.tokens)} tokens · {Math.round(
                (group.rework * 100) / Math.max(1, group.tokens)
              )}% rework
            </summary>
            <p>
              {group.runs} runs · {group.tasks} tasks · {fmt(
                Math.round(
                  group.tokens / Math.max(1, lens === 'By Agent' ? group.tasks : group.runs)
                )
              )} tokens per {lens === 'By Agent' ? 'task' : 'run'}
            </p>
            <p>
              {fmt(group.input)} in · {fmt(group.output)} out · {fmt(group.cacheRead)} cache reads · {fmt(
                group.cacheWrite
              )} cache writes
            </p>
            <p>
              {fmt(group.tokens - group.rework)} initial · {fmt(group.rework)} rework · {fmt(
                Math.round(group.duration / 1000)
              )}s · Most tokens in {group.top}
            </p>
            <p class="text-content-secondary">{group.models.join(', ')}</p>
          </details>
        {/each}
      </section>
    {/if}
    <div data-usage class="grid gap-5 tabular-nums">
      <section class="card hero grid gap-5 p-5 md:p-6" aria-label="Tokens over time">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 class="text-small text-content-secondary">Reported tokens</h2>
            <p class="text-display font-display font-bold">
              {totals.reported ? fmt(totals.tokens) : totals.requests ? 'No counts' : '0'}
            </p>
            <p class="text-small text-content-secondary">
              {coverage(totals)}{#if totals.reported}{' '}
                · {fmt(Math.round(totals.tokens / totals.reported))} tokens per {totals.reported <
                totals.requests
                  ? 'counted request'
                  : 'request'}{/if}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
            {#if totals.reported}
              {@render metric('Input', 'input', totals.inputReports ? totals.input : null)}
              {@render metric('Output', 'output', totals.outputReports ? totals.output : null)}
              {#if totals.unsplit}{@render metric('Unsplit', 'unsplit', totals.unsplit)}{/if}
            {/if}
            {#if choices.length > 1}
              <Dropdown
                label="Provider"
                bind:value={provider}
                options={choices.map((v) => ({ value: v.name, label: v.name }))}
              />
            {/if}
          </div>
        </div>
        {#if totals.reported && totals.tokens}
          <div class="plot relative text-caption text-content-muted" bind:clientWidth={width}>
            {#each [0, 1, 2, 3, 4] as level}
              <div class="rule" style:inset-block-start={level * 25 + '%'}>
                <span>{compact.format((peak * (4 - level)) / 4)}</span>
              </div>
            {/each}
            <div class="relative flex h-full">
              {#each view.buckets as b, i}
                {@const title =
                  day(b.at) +
                  (period === '24h' ? ' · ' + time(b.at) + ' to ' + time(b.at + HOUR_MS) : '')}
                <button
                  class="column relative flex min-w-0 flex-1 justify-center items-end rounded-8"
                  type="button"
                  aria-label={title + ', ' + details(b)}
                  onpointerenter={() => (active = i)}
                  onpointerleave={() => (active = null)}
                  onfocus={() => (active = i)}
                  onblur={() => (active = null)}
                  onclick={() => (active = i)}
                  onkeydown={(e) => {
                    if (e.key === 'Escape') active = null;
                  }}
                >
                  <span
                    class="bar"
                    style:block-size={(100 * b.tokens) / peak + '%'}
                    style:min-block-size={b.tokens ? '3px' : '0'}
                  >
                    {#if b.unsplit}<span class="unsplit" style:flex={b.unsplit}></span>{/if}
                    {#if b.output}<span class="output" style:flex={b.output}></span>{/if}
                    {#if b.input}<span class="input" style:flex={b.input}></span>{/if}
                  </span>
                  <span class="tick">{label(b.at, i)}</span>
                </button>
              {/each}
              {#if active !== null && view.buckets[active]}
                {@const bucket = view.buckets[active]}
                <div
                  class="tip card text-content-secondary p-3"
                  aria-hidden="true"
                  style:inset-inline-start={'clamp(0px, calc(' +
                    ((active + 0.5) * 100) / view.buckets.length +
                    '% - 6rem), 100% - 12rem)'}
                >
                  <strong class="block text-content-primary">
                    {day(bucket.at)}{' '}{#if period === '24h'}
                      <br />{time(bucket.at)} to {time(bucket.at + HOUR_MS)}{/if}
                  </strong>
                  {details(bucket)}
                </div>
              {/if}
            </div>
          </div>
        {:else}
          <p class="py-10 text-center text-body text-content-secondary">
            {!totals.requests
              ? 'No AI requests in this period. Usage will appear here after your next request.'
              : totals.reported
                ? 'Your AI reported zero tokens in this period.'
                : 'No token counts were saved for these requests.'}
          </p>
        {/if}
        {#if totals.unsplit}
          <p class="text-caption text-content-secondary">
            Unsplit tokens have no input or output breakdown.
          </p>
        {/if}
        {#if totals.reported < totals.requests}
          <details class="text-small text-content-secondary border-t border-border-subtle pt-3">
            <summary class="cursor-pointer hover:text-content-primary">
              {requests(totals.requests - totals.reported)} without counts · {missing(totals)}
            </summary>
            <p class="text-caption mt-2">
              Older versions of Uuli didn’t save Codex counts. A request can also end without a
              usage report. Totals and percentages include only recorded tokens.
            </p>
            <ul class="mt-3 grid gap-2">
              {#each view.features.filter((f) => f.reported < f.requests) as f}
                <li class="flex flex-wrap justify-between gap-x-4">
                  <span>{f.name}</span>
                  <span>{missing(f)}</span>
                </li>
              {/each}
            </ul>
          </details>
        {/if}
      </section>

      {#if totals.tokens}
        <div class="rankings grid gap-5">
          <section class="card p-5 md:p-6">
            <h2 class="text-heading font-semibold">Usage by activity</h2>
            {#each view.features.filter((f) => f.reported) as f}
              <div class="mt-5 text-body">
                <div class="flex justify-between gap-2">
                  <span>{f.name}</span><strong>{fmt(f.tokens)}</strong>
                </div>
                <div class="my-2 flex h-1.5 overflow-hidden rounded-full bg-surface-inset">
                  {#each parts as key}
                    <span class={key} style:inline-size={(100 * f[key]) / totals.tokens + '%'}
                    ></span>
                  {/each}
                </div>
                <div class="text-caption text-content-secondary flex justify-between gap-2">
                  <span>
                    {coverage(f)}{#if f.inputReports || f.outputReports}{' '}
                      · {split(
                        f.inputReports ? f.input : null,
                        f.outputReports ? f.output : null
                      )}{/if}
                  </span>
                  <span>
                    {f.tokens > 0 && f.tokens / totals.tokens < 0.01
                      ? '<1'
                      : Math.round((100 * f.tokens) / totals.tokens)}%
                  </span>
                </div>
              </div>
            {/each}
          </section>
          <section class="card p-5 md:p-6">
            <h2 class="text-heading font-semibold">Largest requests</h2>
            <ol class="mt-2 divide-y divide-border-subtle">
              {#each view.largest as r}
                <li class="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-body">
                  <div class="min-w-0">
                    <p>{r.feature}</p>
                    <p class="text-caption text-content-secondary">
                      {r.provider} · {dateWords(new Date(r.at))}
                    </p>
                    {#if r.model}<p class="text-caption text-content-muted wrap-anywhere">
                        {r.model}
                      </p>{/if}
                  </div>
                  <div class="text-end">
                    <strong>{fmt(r.tokens)}</strong>
                    <p class="text-caption text-content-secondary">{split(r.input, r.output)}</p>
                  </div>
                </li>
              {/each}
            </ol>
          </section>
        </div>
      {/if}
      <p class="text-caption text-content-muted">
        Uuli keeps this report on your Mac. Input includes cached tokens when reported.
      </p>
    </div>
  {:else if !failed}
    <p class="text-body text-content-secondary" role="status">Loading usage…</p>
  {/if}
</Page>

<style>
  [aria-pressed='true'] {
    background: var(--color-surface-inset);
    color: var(--color-content-primary);
  }
  .hero {
    background:
      radial-gradient(ellipse at 10% 0%, var(--color-accent-surface), transparent 60%),
      var(--color-surface-card);
  }
  .dot {
    inline-size: 0.55rem;
    block-size: 0.55rem;
    border-radius: 50%;
  }
  .input {
    background: linear-gradient(var(--color-accent-label), var(--color-band-4));
  }
  .output {
    background: var(--color-band-2);
  }
  .unsplit {
    background: var(--color-status-caution-label);
  }
  .plot {
    block-size: 12rem;
    margin-block: 1rem 2rem;
    margin-inline: 3rem 1rem;
  }
  .rule {
    position: absolute;
    inline-size: 100%;
    border-block-start: 1px dashed var(--color-border-subtle);
  }
  .rule span {
    position: absolute;
    inset-inline-end: calc(100% + 0.7rem);
    transform: translateY(-50%);
  }
  .bar {
    display: flex;
    flex-direction: column;
    inline-size: min(65%, 3.5rem);
    border-start-start-radius: 0.45rem;
    border-start-end-radius: 0.45rem;
    overflow: hidden;
    transition: block-size var(--motion-base) var(--ease-out-soft);
  }
  .column:is(:focus-visible, :hover) {
    background: var(--color-accent-surface);
    color: var(--color-content-primary);
  }
  .tick {
    position: absolute;
    inset-block-start: calc(100% + 0.65rem);
    white-space: nowrap;
  }
  .tip {
    position: absolute;
    inset-block-start: -1.5rem;
    inline-size: 12rem;
    pointer-events: none;
    background: var(--color-surface-sunken);
    border-color: var(--color-accent-line);
  }
  .rankings {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 21rem), 1fr));
    align-items: start;
  }
</style>
