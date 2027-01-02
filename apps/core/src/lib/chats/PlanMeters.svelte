<script lang="ts">
  import { Popover } from 'bits-ui';
  import { clock, dateWords } from '@uuli/contract';
  import type { PlanUsage, PlanWindow } from './models.ts';
  import UsageRing from './UsageRing.svelte';

  let { usage }: { usage?: PlanUsage } = $props();
  let now = $state(Date.now());
  function format(at: number) {
    const date = new Date(at);
    return dateWords(date) + ' at ' + clock(date);
  }
  $effect(() => {
    const { week, fiveHours } = usage ?? {};
    now = Date.now();
    const timers = [week, fiveHours].flatMap((w) =>
      w && w.expires > Date.now()
        ? [setTimeout(() => (now = Date.now()), w.expires - Date.now() + 1)]
        : []
    );
    return () => timers.forEach((t) => clearTimeout(t));
  });
</script>

{#snippet meter(period: PlanWindow | undefined, label: string)}
  {const current = $derived(period && now < period.expires ? period : undefined)}
  {const info = $derived(
    current
      ? 'Updated ' +
          format(current.asOf) +
          (current.resetsAt ? ' · Resets ' + format(current.resetsAt) : '')
      : 'No current usage reported by this AI.'
  )}
  <span aria-hidden="true" class="@max-[380px]:hidden">·</span>
  <Popover.Root>
    <Popover.Trigger
      type="button"
      class="inline-flex items-center gap-1 rounded-6 px-1 py-0.5 whitespace-nowrap tabular-nums hover:bg-surface-card-hover hover:text-content-primary {current &&
      current.left <= 15
        ? 'text-status-caution-label'
        : 'text-content-muted'}"
      title={info}
    >
      <UsageRing left={current?.left} />
      {current ? current.left + '%' : '–'}
      {label}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        aria-label={label + ' plan usage'}
        side="top"
        align="end"
        sideOffset={5}
        collisionPadding={10}
        class="z-50 grid gap-1 max-w-[min(16rem,calc(100vw-1.25rem))] rounded-12 border border-border-subtle bg-surface-card p-3 text-small text-content-secondary shadow-2"
      >
        <strong class="font-medium text-content-primary">
          {label === 'weekly' ? 'Weekly' : '5-hour'} plan usage
        </strong>
        {#if current}<span class="tabular-nums">{current.left}% left</span>{/if}
        <span>{info}</span>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
{/snippet}

{@render meter(usage?.week, 'weekly')}
{@render meter(usage?.fiveHours, '5h')}
