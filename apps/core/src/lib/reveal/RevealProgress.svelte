<script lang="ts">
  import type { ProgressGroup } from './chapters.ts';

  /**
   * Where the person is, as a row of short bars. With chapters the row is cut
   * into runs: every bar is always there, but only the run being told is drawn
   * at full length, so twenty-odd beats read as "the third of eight parts,
   * second of three" instead of a ruler. One run (an older reveal) draws as
   * the plain row it always was.
   */
  let {
    groups,
    index,
    label,
    timed = false,
    fill = $bindable(undefined)
  }: {
    groups: ProgressGroup[];
    /** The current item, counted across every run. */
    index: number;
    /** What a screen reader hears for the whole row. */
    label: string;
    /** The current bar fills as its beat plays (the player's loop stretches `fill`). Otherwise it is simply lit. */
    timed?: boolean;
    fill?: HTMLElement;
  } = $props();

  const grouped = $derived(groups.length > 1);
</script>

<ol class={['beats', { grouped: grouped, timed: timed }]} aria-label={label}>
  {#each groups as group, g (g)}
    {const here = $derived(index >= group.start && index < group.start + group.count)}
    <li class={['run', { here: here || !grouped }]} title={group.label || undefined}>
      {#each { length: group.count }, k (k)}
        {const i = $derived(group.start + k)}
        <span class={['beat', { done: i < index, now: i === index }]} aria-hidden="true">
          {#if i === index}<span class="fill" bind:this={fill}></span>{/if}
        </span>
      {/each}
    </li>
  {/each}
</ol>

<style>
  .beats {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    margin: 0 0.4rem;
    padding: 0;
    list-style: none;
  }
  .beats.grouped {
    gap: 0.5rem;
  }
  .run {
    display: flex;
    gap: 2px;
  }
  .run.here {
    gap: 0.3rem;
  }
  .beat {
    inline-size: 0.28rem;
    block-size: 3px;
    border-radius: 999px;
    overflow: hidden;
    background: color-mix(in oklab, var(--color-content-primary) 16%, transparent);
  }
  .here .beat {
    inline-size: 1.6rem;
  }
  .grouped .here .beat {
    inline-size: 1.35rem;
  }
  .beat.done {
    background: color-mix(in oklab, var(--color-content-primary) 62%, transparent);
  }
  .fill {
    display: block;
    block-size: 100%;
    background: var(--color-content-primary);
    scale: 0 1;
    transform-origin: 0 50%;
  }
  .fill:dir(rtl) {
    transform-origin: 100% 50%;
  }
  /* Nothing is stretching the fill (exploring): the current bar is simply lit. */
  .beats:not(.timed) .fill {
    scale: 1 1;
  }
  @media (prefers-reduced-motion: no-preference) {
    .grouped .beat {
      transition: inline-size 450ms var(--ease-out-soft);
    }
    .grouped .run {
      transition: gap 450ms var(--ease-out-soft);
    }
  }
</style>
