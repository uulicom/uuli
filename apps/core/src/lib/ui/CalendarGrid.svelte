<script lang="ts">
  import { Calendar } from 'bits-ui';
  import type { DateValue } from '@internationalized/date';
  import { MONTHS } from '@uuli/contract';
  import Icon from './Icon.svelte';
  let {
    label,
    busy,
    minimum,
    maximum,
    selected,
    page = $bindable(),
    year = $bindable(null),
    counts,
    choose
  }: {
    label: string;
    busy: boolean;
    minimum: DateValue;
    maximum?: DateValue;
    selected?: DateValue;
    page: DateValue;
    year?: number | null;
    counts?: Map<string, number>;
    choose: (day: DateValue | undefined) => void;
  } = $props();
  const quiet =
    'inline-flex items-center justify-center rounded-8 hover:bg-surface-inset text-content-secondary hover:text-content-primary disabled:opacity-40';
</script>

<div class="px-3 py-2">
  {#if year !== null}
    {const y = $derived(year)}
    <div class="flex items-center gap-1">
      <button
        type="button"
        class="{quiet} me-auto h-8 px-2 font-semibold"
        onclick={() => (year = null)}
      >
        {year}
        <Icon name="chevron-down" size={14} />
      </button>
      <button
        type="button"
        class="{quiet} size-8"
        aria-label="Previous year"
        disabled={y <= minimum.year}
        onclick={() => (year = y - 1)}
      >
        <span class="rotate-180"><Icon name="chevron-right" size={16} /></span>
      </button>
      <button
        type="button"
        class="{quiet} size-8"
        aria-label="Next year"
        disabled={y >= (maximum?.year ?? 9999)}
        onclick={() => (year = y + 1)}
      >
        <Icon name="chevron-right" size={16} />
      </button>
    </div>
    <div class="grid grid-cols-3 gap-1 py-2">
      {#each Array(12) as _, i}
        {const month = $derived(page.set({ year: y, month: i + 1, day: 1 }))}
        <button
          type="button"
          class="{quiet} h-12"
          disabled={month.add({ months: 1 }).compare(minimum) <= 0 ||
            (!!maximum && month.compare(maximum) > 0)}
          onclick={() => {
            page = month.compare(minimum) < 0 ? minimum : month;
            year = null;
          }}
        >
          {MONTHS[month.month - 1].slice(0, 3)}
        </button>
      {/each}
    </div>
  {/if}
  <div hidden={year !== null}>
    <Calendar.Root
      type="single"
      bind:placeholder={page}
      value={selected}
      onValueChange={choose}
      preventDeselect
      minValue={minimum}
      maxValue={maximum}
      disabled={busy}
      calendarLabel={label}
      locale="en-US"
      weekdayFormat="short"
    >
      {#snippet children({ months, weekdays })}
        <Calendar.Header class="flex items-center gap-1">
          <button
            type="button"
            class="hover:bg-surface-inset me-auto flex h-8 items-center gap-1 rounded-8 px-2 font-semibold"
            aria-label="Choose month and year"
            onclick={() => (year = page.year)}
          >
            <Calendar.Heading /><Icon name="chevron-down" size={14} />
          </button>
          <Calendar.PrevButton class="{quiet} size-8">
            <span class="rotate-180"><Icon name="chevron-right" size={16} /></span>
          </Calendar.PrevButton>
          <Calendar.NextButton class="{quiet} size-8">
            <Icon name="chevron-right" size={16} />
          </Calendar.NextButton>
        </Calendar.Header>
        {#each months as month}
          <Calendar.Grid class="text-caption w-full table-fixed text-center tabular-nums">
            <Calendar.GridHead>
              <Calendar.GridRow>
                {#each weekdays as weekday}<Calendar.HeadCell
                    class="text-content-secondary h-7 font-medium"
                  >
                    {weekday.slice(0, 2)}
                  </Calendar.HeadCell>{/each}
              </Calendar.GridRow>
            </Calendar.GridHead>
            <Calendar.GridBody>
              {#each month.weeks as week}
                <Calendar.GridRow>
                  {#each week as date}
                    {const n = $derived(counts?.get(date.toString()) ?? 0)}
                    <Calendar.Cell {date} month={month.value}>
                      <Calendar.Day
                        title={n ? n + ' other ' + (n === 1 ? 'item' : 'items') : undefined}
                        class="hover:bg-surface-inset data-selected:bg-accent data-selected:text-content-inverted data-today:ring-accent-line relative mx-auto grid size-8 cursor-pointer place-items-center rounded-full data-disabled:pointer-events-none data-disabled:opacity-35 data-today:ring-1 data-selected:font-semibold"
                      >
                        {date.day}
                        {#if n}<span
                            class="absolute inset-e-1/2 size-0.75 translate-x-1/2 rounded-full bg-current"
                            style="inset-block-end:3px"
                          ></span>{/if}
                      </Calendar.Day>
                    </Calendar.Cell>
                  {/each}
                </Calendar.GridRow>
              {/each}
            </Calendar.GridBody>
          </Calendar.Grid>
        {/each}
      {/snippet}
    </Calendar.Root>
    {#if counts?.size}<p class="text-caption text-content-secondary mt-1 text-center">
        • Other scheduled items
      </p>{/if}
  </div>
</div>
