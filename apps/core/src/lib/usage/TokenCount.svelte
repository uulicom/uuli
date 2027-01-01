<script lang="ts">
  import { exactTokens, formatCompactTokens as compact } from '#lib/ui/format.ts';
  import { partial, type Count, type Row } from './report.ts';

  /** One count. A dash when nobody reported it, a plus when only some requests did. */
  let {
    value,
    row,
    of
  }: {
    value: number | null;
    /** The row and count this comes from, where its coverage is known. */
    row?: Row;
    of?: Count;
  } = $props();
</script>

{#if value === null}
  <span class="text-content-muted" title="None reported">
    <span aria-hidden="true">–</span><span class="sr-only">None reported</span>
  </span>
{:else if row && of && partial(row, of)}
  <span
    title={'At least ' +
      exactTokens(value) +
      '. ' +
      row.reports?.[of]?.toLocaleString() +
      ' of ' +
      row.requests.toLocaleString() +
      ' requests reported it.'}
  >
    <span class="sr-only">{'At least '}</span>{compact(value)}<span aria-hidden="true">+</span>
  </span>
{:else}<span title={exactTokens(value)}>{compact(value)}</span>{/if}
