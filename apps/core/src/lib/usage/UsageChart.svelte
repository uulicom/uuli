<script lang="ts">
  import { clock, dateWords, dayOf, HOUR_MS, weekdayOf, WEEKDAYS } from '@uuli/contract';
  import { formatCompactTokens as compact } from '#lib/ui/format.ts';
  import {
    hourly as byHour,
    knownFrom,
    providerStyle,
    scale,
    stacks,
    type UsageReport,
    type UsageView
  } from './report.ts';

  /** Tokens over time, one column for each hour or day, stacked by provider. */
  let { report, view }: { report: UsageReport; view: UsageView } = $props();
  let width = $state(700);
  let active = $state<number | null>(null);

  const data = $derived(stacks(report, view));
  const peak = $derived(scale(Math.max(0, ...data.buckets.map((b) => b.tokens))));
  const hourly = $derived(byHour(report));
  const known = $derived(knownFrom(report));
  const time = (at: number) => clock(new Date(at));
  const day = (at: number) => dateWords(dayOf(at));
  const title = (at: number) =>
    day(at) + (hourly ? ' · ' + time(at) + ' to ' + time(at + HOUR_MS) : '');
  const requests = (n: number) => n.toLocaleString() + (n === 1 ? ' request' : ' requests');
  function label(at: number, i: number) {
    if (report.period === '7d') return WEEKDAYS[weekdayOf(dayOf(at))].slice(0, 3);
    // About eight dates across, or four where there is little room.
    const step = hourly
      ? width < 340
        ? 8
        : width < 580
          ? 6
          : 3
      : Math.ceil(data.buckets.length / (width < 480 ? 4.5 : 8));
    // No year: it would not fit, and a report never covers the same date twice.
    return i % step ? '' : hourly ? time(at) : dateWords(dayOf(at), new Date(at));
  }
  // Nothing is kept from before the oldest request, so an empty column there is not a zero.
  const unknown = (i: number) =>
    !data.buckets[i].requests && (data.buckets[i + 1]?.at ?? Infinity) <= known;
  function words(b: (typeof data.buckets)[number], i: number) {
    if (unknown(i)) return title(b.at) + ', Nothing saved';
    const counted =
      b.reported === b.requests
        ? requests(b.requests)
        : b.reported.toLocaleString() + ' of ' + requests(b.requests) + ' counted';
    return [
      title(b.at),
      b.reported ? b.tokens.toLocaleString() + ' tokens' : b.requests ? 'No counts' : '0 tokens',
      ...b.parts.filter((p) => p.tokens).map((p) => p.name + ' ' + p.tokens.toLocaleString()),
      counted
    ].join(', ');
  }
</script>

<div class="grid gap-1">
  <ul class="text-caption text-content-secondary flex flex-wrap gap-x-4 gap-y-1">
    {#each data.providers as name (name)}
      <li class="flex items-center gap-1.5">
        <span class="size-2 rounded-full" style:background={providerStyle(name).color}></span>
        {name}
      </li>
    {/each}
  </ul>
  <div class="plot text-caption text-content-muted relative" bind:clientWidth={width}>
    {#each [4, 3, 2, 1, 0] as level (level)}
      <div class="rule" style:inset-block-end={level * 25 + '%'}>
        <span>{compact((peak * level) / 4)}</span>
      </div>
    {/each}
    <div class="relative flex h-full">
      {#each data.buckets as b, i (b.at)}
        <button
          type="button"
          class="column relative flex min-w-0 flex-1 items-end justify-center rounded-8"
          aria-label={words(b, i)}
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
            {#each b.parts as part (part.name)}
              {#if part.tokens}
                <span style:flex={part.tokens} style:background={providerStyle(part.name).color}
                ></span>
              {/if}
            {/each}
          </span>
          <span class="tick">{label(b.at, i)}</span>
        </button>
      {/each}
      {#if active !== null && data.buckets[active]}
        {@const b = data.buckets[active]}
        <div
          class="tip card text-content-secondary grid gap-1 p-3"
          aria-hidden="true"
          style:inset-inline-start={'clamp(0px, calc(' +
            ((active + 0.5) * 100) / data.buckets.length +
            '% - 6.5rem), 100% - 13rem)'}
        >
          <strong class="text-content-primary">{title(b.at)}</strong>
          {#each b.parts.filter((p) => p.tokens) as part (part.name)}
            <span class="flex items-center gap-1.5">
              <span class="size-2 rounded-full" style:background={providerStyle(part.name).color}
              ></span>
              {part.name}
              <span class="text-content-primary ms-auto">{part.tokens.toLocaleString()}</span>
            </span>
          {/each}
          <span class="flex justify-between gap-2">
            <span>
              {unknown(active)
                ? 'Nothing saved'
                : b.reported === b.requests
                  ? requests(b.requests)
                  : b.reported + ' of ' + requests(b.requests) + ' counted'}
            </span>
            {#if b.reported}<strong class="text-content-primary">
                {b.tokens.toLocaleString()}
              </strong>{/if}
          </span>
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .plot {
    block-size: 12rem;
    margin-block: 1rem 2rem;
    margin-inline: 3.25rem 0.5rem;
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
    white-space: nowrap;
  }
  .bar {
    display: flex;
    flex-direction: column-reverse;
    gap: 1px;
    inline-size: min(65%, 3.5rem);
    border-start-start-radius: 0.3rem;
    border-start-end-radius: 0.3rem;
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
    inline-size: 13rem;
    z-index: 1;
    pointer-events: none;
    background: var(--color-surface-sunken);
    border-color: var(--color-accent-line);
  }
</style>
