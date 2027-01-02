<script lang="ts">
  import { Popover } from 'bits-ui';
  import { parseDate, type DateValue } from '@internationalized/date';
  import { dateWords, isDay, type Day } from '@uuli/contract';
  import CalendarGrid from '#lib/ui/CalendarGrid.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    label,
    value,
    minimum,
    maximum,
    busy,
    onpick
  }: {
    label: string;
    value: Day;
    minimum: Day;
    maximum: Day;
    busy: boolean;
    onpick: (day: Day) => void;
  } = $props();
  let open = $state(false);
  let page = $state.raw<DateValue>();
  function choose(date: DateValue | undefined) {
    const day = date?.toString();
    if (busy || !isDay(day) || day < minimum || day > maximum) return;
    onpick(day);
    open = false;
  }
</script>

<div class="text-small grid content-start gap-1.5 font-medium">
  <span>{label}</span>
  <Popover.Root
    bind:open
    onOpenChange={(next) => {
      if (next) page = parseDate(value);
    }}
  >
    <Popover.Trigger
      type="button"
      disabled={busy}
      aria-label={label + ', ' + dateWords(value)}
      class="field text-small flex h-8 w-full items-center justify-between gap-2 px-2.5 font-normal"
    >
      {dateWords(value)}
      <Icon name="calendar" size={15} />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        aria-label={label}
        sideOffset={6}
        collisionPadding={12}
        class="bg-surface-card text-content-primary border-border-control rounded-16 z-50 w-[21rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto border shadow-xl"
        style="max-block-size:var(--bits-popover-content-available-height)"
      >
        {#if page}
          <CalendarGrid
            {label}
            {busy}
            minimum={parseDate(minimum)}
            maximum={parseDate(maximum)}
            selected={parseDate(value)}
            bind:page
            {choose}
          />
        {/if}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
</div>
