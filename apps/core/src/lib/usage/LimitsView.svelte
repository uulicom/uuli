<script lang="ts">
  import { clock, dateWords } from '@uuli/contract';
  import { AI_NAME } from '#lib/chats/progress.ts';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import { age, countdown, limitRows, LOW, type LimitsReport } from './limits.ts';
  import { providerStyle } from './report.ts';

  /** The Limits tab: what each profile has left. Every bar starts and ends at the same place. */
  let { report, now }: { report: LimitsReport; now: number } = $props();
  const rows = $derived(limitRows(report, now));
  const exact = (at: number) => dateWords(new Date(at)) + ' at ' + clock(new Date(at));
</script>

<section class="limits card px-5 py-2 md:px-6" aria-label="Plan limits">
  <ul class="divide-border-subtle divide-y tabular-nums">
    {#each rows as row (row.id)}
      {const mark = $derived(providerStyle(AI_NAME[row.cli]).mark)}
      <li class="profile grid items-center gap-x-6 gap-y-3 py-4">
        <div class="flex min-w-0 items-center gap-2.5">
          {#if mark}<span aria-hidden="true" class="inline-flex">
              <ProviderMark id={mark} size={20} />
            </span>{/if}
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h2 class="text-body font-semibold wrap-anywhere">{row.label}</h2>
              {#if row.limited}<span
                  class="bg-status-caution-surface text-status-caution-label text-caption rounded-full px-2 font-medium"
                >
                  Limited
                </span>{/if}
            </div>
            <p class="text-caption text-content-secondary">
              {AI_NAME[row.cli]}{#if row.asOf}{' '}
                · <span title={exact(row.asOf)}>Updated {age(now - row.asOf)}</span>{/if}
            </p>
          </div>
        </div>
        {#if row.lines.length}
          <div class="grid gap-2.5">
            {#each row.lines as line (line.label)}
              {const low = $derived(line.left !== null && line.left <= LOW)}
              <div class="window text-small grid items-center gap-x-3 gap-y-1">
                <span class="text-content-secondary">{line.label}</span>
                {#if line.left === null}
                  <span class="track border-border-control border border-dashed" aria-hidden="true"
                  ></span>
                  <span class="text-content-muted text-end">Expired</span>
                  <span class="reset text-caption text-content-muted">
                    Waiting for a new reading
                  </span>
                {:else}
                  <span
                    class="track bg-surface-inset overflow-hidden"
                    role="meter"
                    aria-label={row.label + ' ' + line.label + ' limit left'}
                    aria-valuemin="0"
                    aria-valuemax="100"
                    aria-valuenow={line.left}
                    aria-valuetext={line.left + '% left'}
                  >
                    <span
                      class="block h-full rounded-full {low ? 'bg-status-caution' : 'bg-accent'}"
                      style:inline-size={line.left + '%'}
                    ></span>
                  </span>
                  <span
                    class="text-end font-medium {low
                      ? 'text-status-caution-label'
                      : 'text-content-primary'}"
                  >
                    {line.left}% left
                  </span>
                  <span
                    class="reset text-caption text-content-secondary"
                    title={line.resetsAt ? exact(line.resetsAt) : undefined}
                  >
                    {line.resetsAt ? 'Resets ' + countdown(line.resetsAt - now) : 'No reset time'}
                  </span>
                {/if}
              </div>
            {/each}
            <!-- The bars have room, so say why this profile is still last. -->
            {#if row.limited && row.room !== 0}
              <p class="text-caption text-content-secondary">
                Stopped by a limit not shown in these readings.
              </p>
            {/if}
          </div>
        {:else}
          <p class="text-small text-content-muted">
            {row.limited
              ? 'This AI reached a limit and gave no reading.'
              : 'No current limit. It appears after this AI next answers and reports one.'}
          </p>
        {/if}
      </li>
    {:else}
      <li class="text-body text-content-secondary py-10 text-center">
        No AI plan to show. Local models, ACP agents and private mode have no plan limits.
      </li>
    {/each}
  </ul>
</section>

<style>
  /* The sidebar's width varies, so the card's own width picks the layout, never the window's. */
  .limits {
    container-type: inline-size;
  }
  .profile {
    grid-template-columns: minmax(0, 1fr);
  }
  /* Narrow: the reset takes its own line under the bar. */
  .window {
    grid-template-columns: 3.5rem minmax(0, 1fr) 5rem;
  }
  .track {
    display: block;
    block-size: 0.5rem;
    border-radius: 999px;
  }
  .reset {
    grid-column: 2 / -1;
    overflow-wrap: anywhere;
  }
  @container (width >= 28rem) {
    .window {
      grid-template-columns: 3.5rem minmax(4rem, 1fr) 5rem 10rem;
    }
    .reset {
      grid-column: auto;
      text-align: end;
    }
  }
  /* Beside its name, a window still has at least 28rem. */
  @container (width >= 46rem) {
    .profile {
      grid-template-columns: minmax(0, 15rem) minmax(0, 1fr);
    }
  }
</style>
