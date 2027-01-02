<script lang="ts">
  import { Calendar, Popover } from 'bits-ui';
  import { parseDate, type DateValue } from '@internationalized/date';
  import { tick, untrack } from 'svelte';
  import {
    dateWords,
    dayOf,
    dueDay,
    dueFrom,
    MONTHS,
    WEEKDAYS,
    weekdayOf,
    type Day,
    type Due
  } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import { calendarDue, fieldValue } from './custom-due.ts';
  import { kept } from './store.svelte.ts';
  import type { KeeperView } from './types.ts';

  let {
    item,
    label,
    busy,
    current,
    clearable,
    onpick
  }: {
    item: Pick<KeeperView, 'id' | 'title'>;
    label: string;
    busy: boolean;
    current: Due | null;
    clearable: boolean;
    onpick: (iso: string | null) => void;
  } = $props();

  // A new draft on every open. Only a date press or Set can save it.
  const initial = untrack(() => current);
  let now = $state(new Date());
  const today = $derived(parseDate(dayOf(now)));
  const original = initial ? parseDate(dueDay(initial)) : undefined;
  const start = original && original.compare(untrack(() => today)) >= 0 ? original : undefined;
  let selected = $state.raw<DateValue | undefined>(start);
  let page = $state.raw<DateValue>(start ?? untrack(() => today));
  let year = $state<number | null>(null);
  function short(day: DateValue) {
    const date = day.toString() as Day;
    return `${WEEKDAYS[weekdayOf(date)].slice(0, 3)}, ${dateWords(date, now)}`;
  }
  const quick = $derived([
    { label: 'Today', day: today },
    { label: 'Tomorrow', day: today.add({ days: 1 }) },
    { label: 'In a week', day: today.add({ days: 7 }) }
  ]);
  const counts = $derived.by(() => {
    const result = new Map<string, number>();
    for (const other of kept.open) {
      if (other.id === item.id) continue;
      const date = dueFrom(other.due, other.due_day);
      if (date) {
        const day = dueDay(date);
        result.set(day, (result.get(day) ?? 0) + 1);
      }
    }
    return result;
  });
  const timed = initial && 'at' in initial ? new Date(initial.at) : null;
  let withTime = $state(!!timed);
  const defaults = timed ?? new Date(Date.now() + 3600000);
  let hour = $state(String(defaults.getHours() % 12 || 12));
  let minute = $state(timed ? fieldValue(timed).slice(-2) : '00');
  let pm = $state(defaults.getHours() >= 12);
  let hourInput = $state<HTMLInputElement>();
  let addButton = $state<HTMLButtonElement>();
  let refused = $state(false);
  let changedTime = $state(false);
  const valid = $derived(/^(0?[1-9]|1[0-2])$/.test(hour) && /^[0-5]\d$/.test(minute));
  const time = $derived(
    valid ? String((Number(hour) % 12) + (pm ? 12 : 0)).padStart(2, '0') + ':' + minute : ''
  );
  const value = $derived(
    selected ? calendarDue(selected.toString(), withTime ? time : null, now) : null
  );

  function apply(day: DateValue) {
    now = new Date();
    const pick = calendarDue(day.toString(), withTime ? time : null, now);
    refused = !pick;
    if (pick && !busy) onpick(pick);
  }
  function choose(day: DateValue | undefined) {
    if (!day || busy) return;
    selected = day;
    page = day;
    year = null;
    refused = false;
    if (!withTime) apply(day);
  }
  async function toggleTime() {
    withTime = !withTime;
    refused = false;
    changedTime = true;
    year = null;
    if (withTime && (!selected || selected.year !== page.year || selected.month !== page.month))
      selected = page;
    await tick();
    if (withTime) hourInput?.select();
    else addButton?.focus();
  }
  const quiet =
    'inline-flex items-center justify-center rounded-8 hover:bg-surface-inset text-content-secondary hover:text-content-primary disabled:opacity-40';
  const primary =
    'bg-action-primary text-action-primary-label rounded-8 px-3 h-8 font-semibold disabled:opacity-45';
</script>

<fieldset disabled={busy} class="text-small min-w-0" aria-busy={busy}>
  <div class="flex items-start gap-3 px-4 pt-4">
    <div class="min-w-0 flex-1">
      <h3 class="font-semibold">{label}</h3>
      <p class="text-caption text-content-secondary truncate" title={item.title}>{item.title}</p>
    </div>
    <Popover.Close aria-label="Close date picker" class="{quiet} size-7">
      <Icon name="x" size={16} />
    </Popover.Close>
  </div>
  <div class="border-border-subtle border-b p-2">
    {#each quick as q, i (q.label)}
      <button
        type="button"
        class="hover:bg-surface-inset flex w-full items-center gap-2.5 rounded-8 px-2 py-1.5 text-start"
        onclick={() => choose(q.day)}
      >
        <span class={['text-accent-label', 'text-status-success-label', 'text-status-busy'][i]}>
          <Icon name={i === 0 ? 'clock' : 'calendar'} size={15} />
        </span>
        {q.label}<span class="text-caption text-content-secondary ms-auto">{short(q.day)}</span>
      </button>
    {/each}
  </div>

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
          disabled={y <= today.year}
          onclick={() => (year = y - 1)}
        >
          <span class="rotate-180"><Icon name="chevron-right" size={16} /></span>
        </button>
        <button
          type="button"
          class="{quiet} size-8"
          aria-label="Next year"
          disabled={y >= 9999}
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
            disabled={month.add({ months: 1 }).compare(today) <= 0}
            onclick={() => {
              page = month.compare(today) < 0 ? today : month;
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
        minValue={today}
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
                      {const n = $derived(counts.get(date.toString()) ?? 0)}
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
      {#if counts.size}<p class="text-caption text-content-secondary mt-1 text-center">
          • Other scheduled items
        </p>{/if}
    </div>
  </div>
  <div class="border-border-subtle border-t px-3 py-2">
    {#if withTime}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          if (selected) apply(selected);
        }}
      >
        <div class="flex items-center gap-1">
          <input
            aria-label="Hour"
            type="text"
            inputmode="numeric"
            maxlength="2"
            class="field h-8 w-10 text-center tabular-nums"
            bind:this={hourInput}
            bind:value={hour}
            onfocus={(e) => e.currentTarget.select()}
          />
          <span>:</span>
          <input
            aria-label="Minute"
            type="text"
            inputmode="numeric"
            maxlength="2"
            class="field h-8 w-10 text-center tabular-nums"
            bind:value={minute}
            onfocus={(e) => e.currentTarget.select()}
            onblur={() => {
              if (/^\d$/.test(minute)) minute = '0' + minute;
            }}
          />
          <div class="bg-surface-sunken ms-1 flex rounded-8 p-0.5">
            {#each ['AM', 'PM'] as half, i}
              <button
                type="button"
                aria-pressed={pm === !!i}
                class="aria-pressed:bg-surface-inset text-content-secondary aria-pressed:text-content-primary h-7 rounded-6 px-2"
                onclick={() => (pm = !!i)}
              >
                {half}
              </button>
            {/each}
          </div>
          <button type="button" class="{quiet} ms-auto h-8 px-2" onclick={toggleTime}>
            All day
          </button>
        </div>
        <div class="mt-2 flex items-center justify-between gap-2">
          <span class="text-caption text-content-secondary" role="status">
            {!valid
              ? 'Enter a valid time.'
              : !value
                ? 'Choose a valid future time.'
                : selected
                  ? short(selected)
                  : 'Pick a date'}
          </span>
          <button type="submit" disabled={!value} class={primary}>Set time</button>
        </div>
      </form>
    {:else}
      <div class="flex items-center justify-between">
        <button
          type="button"
          class="{quiet} h-8 gap-1.5 px-2"
          bind:this={addButton}
          onclick={toggleTime}
        >
          <Icon name="clock" size={14} />Add time
        </button>
        {#if clearable}<button
            type="button"
            class="{quiet} h-8 gap-1.5 px-2"
            onclick={() => onpick(null)}
          >
            <Icon name="x" size={14} />{current ? 'Remove date' : 'No date'}
          </button>{/if}
      </div>
      {#if refused}<p role="status" class="text-caption text-content-secondary">
          Choose today or a later day.
        </p>{/if}
      {#if selected && changedTime}
        <button
          type="button"
          class="{primary} mt-1 w-full"
          disabled={!value}
          onclick={() => selected && apply(selected)}
        >
          Set {short(selected)} • All day
        </button>
      {/if}
    {/if}
  </div>
</fieldset>
