<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { MemoryNode } from '@uuli/contract';
  import SourceGlyph from '#lib/reveal/SourceGlyph.svelte';
  import { sourceLabel, joinNames, splitNumbers, valueBreaks } from '#lib/reveal/sources.ts';
  import {
    bucketsOf,
    factName,
    factValue,
    orderedFacts,
    sayDate,
    sourcesOf,
    type Row
  } from './neighbours.ts';
  import type { DetailNode } from './types.ts';

  /**
   * What Uuli knows about one node, beside the map: its name, its one
   * sentence, its numbers, where it sits, and every connection as a row that
   * walks the map when clicked.
   */
  let {
    node,
    where,
    rows,
    loading,
    grab = false,
    onpick,
    onpeek,
    onclose
  }: {
    node: MemoryNode | DetailNode;
    /** The bucket's name, as the person has it. */
    where: string;
    rows: Row[];
    /** The sentence and numbers are still on their way. */
    loading: boolean;
    /** Take the keyboard on arrival: the person got here from the last panel's rows. */
    grab?: boolean;
    onpick: (id: string) => void;
    /** A row under the pointer or the keyboard: the map rings it. */
    onpeek: (id: string | null) => void;
    onclose: () => void;
  } = $props();

  let panel: HTMLElement | undefined = $state();
  $effect(() => {
    if (grab) panel?.focus({ preventScroll: true });
  });

  const LIMIT = 14;
  let all = $state(false);

  const kind = $derived(
    node.type === 'entity'
      ? 'Across sources'
      : node.type === 'bucket'
        ? 'Area'
        : node.type === 'observation'
          ? 'What Uuli concluded'
          : node.type === 'topic'
            ? 'Topic'
            : node.source
              ? sourceLabel(node.source, platform.words)
              : 'Item'
  );
  const sentence = $derived('text' in node && node.text ? node.text : '');
  // Only the facts a person can read: never a packed list, and a time as its day.
  const FACT_LABELS: Record<string, string> = {
    size: 'Times seen',
    first: 'First seen',
    last: 'Last seen',
    items: 'Places seen',
    aliases: 'Also seen as'
  };
  const FACTS_KEPT_OUT = new Set([
    'months',
    'sites',
    'hours',
    'kinds',
    'sources',
    'peakHour',
    'by'
  ]);
  const facts = $derived(
    orderedFacts(('facts' in node && node.facts) || {})
      .filter(
        ([k, v]) => v !== null && v !== '' && !FACTS_KEPT_OUT.has(k) && !/^\s*[{[]/.test(String(v))
      )
      .map(([k, v]): [string, string] => [
        FACT_LABELS[k] ?? factName(k),
        factValue(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : v)
      ])
  );
  const sources = $derived(node.type === 'entity' ? sourcesOf(rows) : []);
  // An entity whose sightings sit in more than one bucket is a bridge: say what it joins.
  const joins = $derived(node.type === 'entity' ? bucketsOf(rows) : []);
  const shown = $derived(all ? rows : rows.slice(0, LIMIT));
  // An observation's name is its sentence: say it once, as the sentence.
  const title = $derived(node.type === 'observation' ? '' : node.label);
  const body = $derived(node.type === 'observation' ? node.label : sentence);
</script>

<aside class="panel" aria-label="About {node.label}" tabindex="-1" bind:this={panel}>
  <header>
    <span class="mark" class:bright={node.type !== 'item'}>
      {#if node.type === 'item' && node.source}
        <SourceGlyph source={node.source} size={18} />
      {:else if node.type === 'entity'}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="6" cy="7" r="2.2" stroke="currentColor" stroke-width="1.6" />
          <circle cx="18" cy="7" r="2.2" stroke="currentColor" stroke-width="1.6" />
          <circle cx="12" cy="17.5" r="2.6" fill="currentColor" />
          <path
            d="M7.2 8.8 10.6 15M16.8 8.8 13.4 15"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
      {:else if node.type === 'topic'}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="1.4" opacity="0.6" />
          <circle cx="12" cy="11" r="2.3" fill="currentColor" />
          <circle cx="7.8" cy="14" r="1.6" fill="currentColor" />
          <circle cx="16" cy="14.6" r="1.6" fill="currentColor" />
          <circle cx="14.4" cy="7" r="1.4" fill="currentColor" />
        </svg>
      {:else if node.type === 'observation'}
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 3c.7 5.2 2.8 7.3 9 9-6.2 1.7-8.3 3.8-9 9-.7-5.2-2.8-7.3-9-9 6.2-1.7 8.3-3.8 9-9Z"
            fill="currentColor"
          />
        </svg>
      {:else}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.6" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" />
          <circle cx="15.5" cy="9" r="1" fill="currentColor" />
          <circle cx="8.5" cy="10" r="1" fill="currentColor" />
          <circle cx="10" cy="15.5" r="1" fill="currentColor" />
        </svg>
      {/if}
    </span>
    <p class="eyebrow">
      {kind}{#if where && node.type !== 'bucket'}<span class="sep" aria-hidden="true">
          ·
        </span>{where}{/if}
    </p>
    <button
      type="button"
      class="close pressable"
      onclick={onclose}
      aria-label="Close and show the whole map"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="m6 6 12 12M18 6 6 18"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </header>

  {#if title}<h2>{title}</h2>{/if}

  {#if sources.length >= 2}
    <p class="agree">
      <span class="seal" aria-hidden="true">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none">
          <path
            d="m5 12.5 4.5 4.5 9.5-10"
            stroke="currentColor"
            stroke-width="3.2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
      {joinNames(sources.map((s) => sourceLabel(s, platform.words)))} agree
    </p>
  {/if}

  {#if joins.length >= 2}
    <p class="joins">
      <svg width="18" height="10" viewBox="0 0 18 10" fill="none" aria-hidden="true">
        <path d="M3.5 5h11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        <circle cx="3" cy="5" r="2.2" fill="currentColor" />
        <circle cx="15" cy="5" r="2.2" fill="currentColor" />
      </svg>
      Joins {joinNames(joins)}
    </p>
  {/if}

  {#if body}
    <p class="sentence" class:claim={node.type === 'observation'}>
      {#each splitNumbers(body) as part, i (i)}{#if part.kind === 'words'}{part.text}{:else}<strong
            class:date={part.kind === 'date'}
          >
            {part.kind === 'date' ? sayDate(part.text) : part.text}
          </strong>{/if}{/each}
    </p>
  {:else if loading}
    <p class="sentence wait" aria-hidden="true"><span></span><span></span></p>
  {/if}

  {#if facts.length}
    <dl>
      {#each facts as [key, value] (key)}
        <div>
          <dt>{key}</dt>
          <dd>
            {#each valueBreaks(value) as part, p (p)}{#if p > 0}<wbr />{/if}{part}{/each}
          </dd>
        </div>
      {/each}
    </dl>
  {/if}

  {#if rows.length}
    <h3 class="eyebrow">
      {node.type === 'bucket' ? 'In this area' : 'Connections'}
      <span class="count">{rows.length}</span>
    </h3>
    <ul>
      {#each shown as row (row.id)}
        <li>
          <button
            type="button"
            class="row"
            onclick={() => onpick(row.id)}
            onpointerenter={() => onpeek(row.id)}
            onpointerleave={() => onpeek(null)}
            onfocus={() => onpeek(row.id)}
            onblur={() => onpeek(null)}
          >
            <span
              class="glyph"
              class:bridge={row.type === 'entity'}
              class:topic={row.type === 'topic'}
            >
              {#if row.type === 'item' && row.source}
                <SourceGlyph source={row.source} size={15} />
              {:else if row.type === 'topic'}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle
                    cx="12"
                    cy="12"
                    r="9.5"
                    stroke="currentColor"
                    stroke-width="1.6"
                    opacity="0.6"
                  />
                  <circle cx="12" cy="11" r="2.6" fill="currentColor" />
                  <circle cx="7.6" cy="14.2" r="1.8" fill="currentColor" />
                  <circle cx="16.2" cy="14.8" r="1.8" fill="currentColor" />
                </svg>
              {:else if row.type === 'observation'}
                <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M12 3c.7 5.2 2.8 7.3 9 9-6.2 1.7-8.3 3.8-9 9-.7-5.2-2.8-7.3-9-9 6.2-1.7 8.3-3.8 9-9Z"
                    fill="currentColor"
                  />
                </svg>
              {:else}
                <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
                  <circle
                    cx="5"
                    cy="5"
                    r={row.type === 'bucket' ? 3.6 : 4.4}
                    fill={row.type === 'bucket' ? 'none' : 'currentColor'}
                    stroke="currentColor"
                    stroke-width="1.4"
                  />
                </svg>
              {/if}
            </span>
            <span class="words">
              <span class="name">{row.label}</span>
              <span class="sub">{row.via ? `Through ${row.via} · ${row.sub}` : row.sub}</span>
            </span>
          </button>
        </li>
      {/each}
    </ul>
    {#if rows.length > LIMIT && !all}
      <button type="button" class="more pressable" onclick={() => (all = true)}>
        Show {rows.length - LIMIT} more
      </button>
    {/if}
  {/if}
</aside>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    max-block-size: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    padding: 1rem 1rem 0.75rem;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 84%, transparent);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    box-shadow: var(--shadow-3);
    text-align: start;
    animation: mm-panel var(--motion-slow) var(--ease-out-soft) both;
  }
  @keyframes mm-panel {
    from {
      opacity: 0;
      translate: 0 0.6rem;
    }
    to {
      opacity: 1;
      translate: 0 0;
    }
  }

  header {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .mark {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 2.1rem;
    block-size: 2.1rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: var(--color-surface-sunken);
    color: var(--color-content-secondary);
  }
  /* The kinds Uuli made (a bridge, a conclusion) carry the light; a plain item does not. */
  .mark.bright {
    color: var(--color-band-1);
    border-color: color-mix(in oklab, var(--color-band-1) 45%, transparent);
  }
  .eyebrow {
    flex: 1;
    min-inline-size: 0;
    margin: 0;
    font-size: var(--text-level-7);
    line-height: var(--text-level-6--line-height);
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--color-content-muted);
  }
  .close {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 1.75rem;
    block-size: 1.75rem;
    border: 0;
    border-radius: 999px;
    background: none;
    color: var(--color-content-muted);
    cursor: pointer;
  }
  .close:hover {
    background: var(--color-surface-inset);
    color: var(--color-content-primary);
  }

  h2 {
    margin: 0.75rem 0 0;
    font-size: var(--text-level-3);
    line-height: var(--text-level-3--line-height);
    letter-spacing: var(--text-level-3--letter-spacing);
    font-weight: 700;
    overflow-wrap: anywhere;
  }

  .agree {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin: 0.5rem 0 0;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    font-weight: 600;
    color: var(--color-content-secondary);
  }
  .seal {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 1.1rem;
    block-size: 1.1rem;
    border-radius: 999px;
    color: var(--color-content-inverted);
    background: linear-gradient(
      135deg,
      var(--color-band-1),
      var(--color-band-2) 55%,
      var(--color-band-3)
    );
    box-shadow: 0 0 0.9rem color-mix(in oklab, var(--color-band-2) 55%, transparent);
  }

  .joins {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin: 0.35rem 0 0;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    font-weight: 600;
    color: var(--color-content-secondary);
  }
  .joins svg {
    flex: none;
    inline-size: 1.1rem;
    color: var(--color-band-3);
  }

  .sentence {
    margin: 0.6rem 0 0;
    font-size: var(--text-level-5);
    line-height: 1.5;
    color: var(--color-content-secondary);
  }
  .sentence strong {
    font-weight: 700;
    color: var(--color-content-primary);
    font-variant-numeric: tabular-nums;
  }
  /* A date is one piece: never "2026-11-" on one line and "23" on the next. */
  .sentence strong.date {
    white-space: nowrap;
  }
  .sentence.claim {
    margin-block-start: 0.75rem;
    font-size: var(--text-level-4);
    line-height: 1.4;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--color-content-primary);
    text-wrap: balance;
  }
  /* Two quiet bars where the sentence will be, so the panel does not jump when it lands. */
  .wait {
    display: grid;
    gap: 0.45rem;
  }
  .wait span {
    block-size: 0.6rem;
    border-radius: 999px;
    background: var(--color-surface-inset);
  }
  .wait span:last-child {
    inline-size: 62%;
  }

  /*
   * The column minimum holds a value the width of "CHANGELOG.md" on one line at the value's font
   * (116 px measured, against 120 px of card inside 8.6rem), and still fits two cards in the
   * 20rem side panel. A narrower panel takes fewer cards per row, never a value broken mid-word.
   */
  dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(8.6rem, 100%), 1fr));
    gap: 0.5rem;
    margin: 0.85rem 0 0;
  }
  /* Every card in a row is as tall as the tallest, and its value sits at the end, so values line up
     whatever their label's line count. */
  dl div {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-inline-size: 0;
    padding: 0.5rem;
    border-radius: var(--radius-12);
    background: color-mix(in oklab, var(--color-surface-sunken) 70%, transparent);
    border: 1px solid var(--color-border-subtle);
  }
  /* A label that does not fit its card wraps onto a further line, never cut. */
  dt {
    font-size: var(--text-level-7);
    line-height: var(--text-level-7--line-height);
    color: var(--color-content-muted);
    overflow-wrap: anywhere;
  }
  /*
   * A value wider than any card is the only one that wraps: after a "/", "." or "_" where it has
   * one (the break opportunities `valueBreaks` puts in), else at any character.
   */
  dd {
    margin: 0;
    margin-block-start: 0.2rem;
    font-size: var(--text-level-5);
    line-height: 1.2;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  h3.eyebrow {
    flex: none;
    margin-block: 1.1rem 0.35rem;
  }
  .panel:focus {
    outline: none;
  }
  .count {
    margin-inline-start: 0.3rem;
    letter-spacing: 0;
    color: var(--color-content-disabled);
    font-variant-numeric: tabular-nums;
  }
  ul {
    margin: 0 -0.4rem;
    padding: 0;
    list-style: none;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    inline-size: 100%;
    padding: 0.4rem;
    border: 0;
    border-radius: var(--radius-8);
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  .row:hover,
  .row:focus-visible {
    background: color-mix(in oklab, var(--color-surface-inset) 80%, transparent);
  }
  .glyph {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 1.6rem;
    block-size: 1.6rem;
    border-radius: 999px;
    background: var(--color-surface-sunken);
    color: var(--color-content-muted);
  }
  .glyph.bridge {
    color: var(--color-content-primary);
    box-shadow: 0 0 0.7rem color-mix(in oklab, var(--color-band-3) 55%, transparent);
  }
  .glyph.topic {
    color: var(--color-band-1);
  }
  .words {
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .name {
    font-size: var(--text-level-5);
    line-height: 1.3;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub {
    font-size: var(--text-level-7);
    line-height: 1.4;
    color: var(--color-content-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .more {
    align-self: flex-start;
    margin-block-start: 0.25rem;
    padding: 0.3rem 0.4rem;
    border: 0;
    border-radius: var(--radius-8);
    background: none;
    color: var(--color-content-secondary);
    font: inherit;
    font-size: var(--text-level-6);
    font-weight: 600;
    cursor: pointer;
  }
  .more:hover {
    color: var(--color-content-primary);
  }

  .panel :is(button):focus-visible {
    outline: 2px solid var(--color-focus-ring);
    outline-offset: 1px;
  }
</style>
