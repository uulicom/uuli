<script lang="ts">
  import type { PlanUsage, PlanWindow } from './models.ts';
  import UsageRing from './UsageRing.svelte';

  let { usage }: { usage: PlanUsage } = $props();
  let now = $state(Date.now());
  const format = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit'
  });
  $effect(() => {
    const { week, fiveHours } = usage;
    now = Date.now();
    const timers = [week, fiveHours].flatMap((w) =>
      w && w.expires > Date.now()
        ? [setTimeout(() => (now = Date.now()), w.expires - Date.now() + 1)]
        : []
    );
    return () => timers.forEach((t) => clearTimeout(t));
  });
</script>

{#snippet meter(window: PlanWindow | undefined, label: string)}
  {#if window && now < window.expires}
    <span
      class="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums {window.left <= 15
        ? 'text-status-caution-label'
        : 'text-content-secondary'}"
      title={'Updated ' +
        format.format(usage.asOf) +
        (window.resetsAt ? ' · Resets ' + format.format(window.resetsAt) : '')}
    >
      <UsageRing left={window.left} />
      {window.left}% {label} left
    </span>
  {/if}
{/snippet}

{@render meter(usage.week, 'weekly')}
{@render meter(usage.fiveHours, '5h')}
