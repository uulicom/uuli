<script lang="ts">
  import { clock } from '@uuli/contract';
  import { platform } from '#lib/platform.svelte.ts';
  import { linuxAppTime } from './lines.ts';
  import { ribbonHours } from './ribbon.ts';

  /**
   * The day at a glance: one strip from the first thing Uuli noted to the last. Blocks are the
   * app in front (the three you spent longest in wear the accent, strongest first), ticks above
   * are messages, and outlined blocks are calendar events. The words under it say the same
   * thing, so the picture is never the only way to read it.
   */
  interface Moment {
    id: string;
    at: string;
    kind: string;
    app: string | null;
    title?: string;
    minutes: number | null;
  }
  let { moments, legend = true }: { moments: Moment[]; legend?: boolean } = $props();

  const HOUR = 3_600_000;

  const span = $derived.by(() => {
    if (!moments.length) return null;
    const times = moments.map((m) => new Date(m.at).getTime());
    const ends = moments.map((m) => new Date(m.at).getTime() + (m.minutes ?? 0) * 60_000);
    const from = Math.floor(Math.min(...times) / HOUR) * HOUR;
    const minimum = platform.os === 'linux' ? HOUR : 4 * HOUR;
    const to = Math.max(from + minimum, Math.ceil(Math.max(...ends) / HOUR) * HOUR);
    return { from, to };
  });

  const apps = $derived.by(() => {
    const by = new Map<string, number>();
    for (const m of moments)
      if (m.kind === 'focus' && m.app) by.set(m.app, (by.get(m.app) ?? 0) + (m.minutes ?? 0));
    return [...by].sort((a, b) => b[1] - a[1]);
  });
  const rank = (app: string | null) => apps.findIndex(([a]) => a === app);
  const TINT = ['bg-accent', 'bg-accent/60', 'bg-accent/35'];
  const tint = (app: string | null) => TINT[rank(app)] ?? 'bg-content-disabled';

  const pct = (t: number) => (span ? ((t - span.from) / (span.to - span.from)) * 100 : 0);
  /** The ribbon's width in pixels, measured where the hour labels sit. */
  let width = $state(0);
  const hours = $derived.by(() => {
    if (!span) return [];
    const n = Math.round((span.to - span.from) / HOUR);
    return ribbonHours(width, 0, n).map((i) => span.from + i * HOUR);
  });
  const dur = (min: number) =>
    platform.os === 'linux'
      ? linuxAppTime(min, true)
      : min >= 60
        ? `${Math.floor(min / 60)}h ${Math.round(min % 60)}m`
        : `${Math.round(min)}m`;
  const total = $derived(apps.reduce((s, [, m]) => s + m, 0));
</script>

{#if span}
  <figure class="flex flex-col gap-2">
    <div class="relative h-9" aria-hidden="true">
      <div class="bg-surface-inset absolute inset-x-0 bottom-0 h-5 overflow-hidden rounded-6">
        {#each moments.filter((m) => m.kind === 'focus' && m.minutes) as m (m.id)}
          <span
            class="sweep-in absolute inset-y-0 rounded-[3px] {tint(m.app)}"
            style:--at={pct(new Date(m.at).getTime())}
            style:inset-inline-start="{pct(new Date(m.at).getTime())}%"
            style:inline-size="{Math.max(
              0.6,
              ((m.minutes ?? 0) * 60_000 * 100) / (span.to - span.from)
            )}%"
            title="{m.app}, {dur(m.minutes ?? 0)}"
          ></span>
        {/each}
        {#each moments.filter((m) => m.kind === 'event') as m (m.id)}
          <span
            class="border-content-primary sweep-in absolute inset-y-0 rounded-[3px] border-[1.5px]"
            style:--at={pct(new Date(m.at).getTime())}
            style:inset-inline-start="{pct(new Date(m.at).getTime())}%"
            style:inline-size="{Math.max(1.2, (HOUR * 100) / (span.to - span.from) / 2)}%"
            title={m.title}
          ></span>
        {/each}
      </div>
      {#each moments.filter((m) => m.kind === 'message' || m.kind === 'alert') as m (m.id)}
        <span
          class="bg-content-secondary sweep-in absolute top-0.5 -ms-[0.1875rem] size-1.5 rounded-full"
          style:--at={pct(new Date(m.at).getTime())}
          style:inset-inline-start="{pct(new Date(m.at).getTime())}%"
        ></span>
      {/each}
    </div>
    <div
      class="text-content-muted text-caption relative h-4 tabular-nums"
      aria-hidden="true"
      bind:clientWidth={width}
    >
      {#each hours as h, i (h)}
        <span
          class="absolute whitespace-nowrap {i === 0
            ? ''
            : i === hours.length - 1
              ? '-translate-x-full'
              : '-translate-x-1/2'}"
          style:inset-inline-start="{pct(h)}%"
        >
          {clock(new Date(h))}
        </span>
      {/each}
    </div>
    {#if legend}
      <figcaption class="text-content-secondary text-small flex flex-wrap gap-x-4 gap-y-1">
        {#each apps.slice(0, 4) as [app, min] (app)}
          <span class="flex items-center gap-1.5">
            <span class="size-2 rounded-[3px] {tint(app)}" aria-hidden="true"></span>
            {app}
            <span class="text-content-muted tabular-nums">{dur(min)}</span>
          </span>
        {/each}
        {#if apps.length > 4}
          <span class="text-content-muted">
            and {apps.length - 4} more, {dur(total)} in all
          </span>
        {/if}
      </figcaption>
    {:else}
      <figcaption class="sr-only">
        {apps.map(([a, m]) => `${a} ${dur(m)}`).join(', ')}
      </figcaption>
    {/if}
  </figure>
{/if}
