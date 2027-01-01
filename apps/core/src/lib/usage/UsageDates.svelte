<script lang="ts">
  import type { Day } from '@uuli/contract';
  import { KEEP_DAYS, oldestDay, rangeProblem, type DayRange } from './span.ts';

  /** The first and last day of a custom report. Only days the report can cover are passed on. */
  let { range, today, onpick }: { range: DayRange; today: Day; onpick: (range: DayRange) => void } =
    $props();

  // What the fields hold, which can be half typed. A new range from outside replaces it.
  let from = $derived<string>(range.from);
  let to = $derived<string>(range.to);
  const problem = $derived(rangeProblem(from, to, today));
  function changed() {
    if (!problem && (from !== range.from || to !== range.to)) onpick({ from, to } as DayRange);
  }
</script>

<fieldset class="grid gap-2">
  <legend class="sr-only">Custom dates</legend>
  <div class="flex flex-wrap gap-3">
    {#each ['From', 'Through'] as const as name (name)}
      <label class="text-small text-content-secondary grid min-w-0 basis-36 gap-1.5">
        {name}
        <input
          type="date"
          min={oldestDay(today)}
          max={today}
          required
          aria-invalid={!!problem}
          aria-describedby="usage-dates-note"
          class="field h-8.5 min-w-0 px-2"
          bind:value={
            () => (name === 'From' ? from : to),
            (next) => {
              if (name === 'From') from = next;
              else to = next;
            }
          }
          onchange={changed}
        />
      </label>
    {/each}
  </div>
  <p
    id="usage-dates-note"
    role="status"
    class="text-caption {problem ? 'text-status-caution-label' : 'text-content-muted'}"
  >
    {problem ?? `Both days are included. Uuli keeps ${KEEP_DAYS} days.`}
  </p>
</fieldset>
