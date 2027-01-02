<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { Observation } from '@uuli/contract';
  import { attentionWords } from './chapters.ts';
  import { RESOLVE_MS, type Field } from './field.ts';
  import SourceGlyph from './SourceGlyph.svelte';
  import {
    sourceLabel,
    distinctSources,
    joinNames,
    readHeroes,
    splitNumbers,
    whyLine
  } from './sources.ts';

  /**
   * The proof behind one claim, staged in the order an argument is made:
   *
   *   cue 1  the number lands (dots leave the mark and become it)
   *   cue 2  the sources arrive, each one a glyph and its name
   *   cue 3  a line of light runs from every source to one point
   *   cue 4  the seal, and two or three words: "Both agree"
   *
   * Two independent sources meeting at one point is the whole idea: it is why
   * the claim feels true, so it is drawn rather than stated in passing.
   *
   * While it plays, someone is listening to a sentence and reading its caption,
   * so each source says one thing only: where this came from. The counted
   * detail and the claim under the seal are left out of the played beat; a
   * screen reader still gets the detail.
   *
   * `browse` is the same proof when the person is exploring a chapter at their
   * own speed: nothing is being said, so the whole argument arrives in under a
   * second, each source carries its counted detail to read, and the last line
   * gives why it is in and how much attention it takes.
   */
  let {
    observation,
    cue,
    field = undefined,
    mark = undefined,
    playful = false,
    browse = false
  }: {
    observation: Observation;
    cue: number;
    field?: Field;
    /** The mark's slot: where the dots leave from. */
    mark?: HTMLElement;
    /** The contrast beat: the same proof, told with a grin. */
    playful?: boolean;
    /** Explored, not played: everything arrives at once and quickly. Pass `cue={4}` with it. */
    browse?: boolean;
  } = $props();

  /** When each part enters after its cue, in milliseconds: the played pace, or the brisk one. */
  const delay = $derived({
    figure: (i: number) => (browse ? i * 110 : RESOLVE_MS - 420 + i * 320),
    unit: (i: number) => (browse ? 120 + i * 110 : RESOLVE_MS + 80 + i * 320),
    label: (i: number) => (browse ? 180 + i * 110 : RESOLVE_MS + 160 + i * 320),
    card: (i: number) => (browse ? 200 + i * 100 : i * 380 + 300),
    thread: browse ? 520 : 0,
    seal: browse ? 800 : 0
  });
  const share = $derived(browse ? attentionWords(observation.attention) : '');

  const uid = $props.id();
  const heroes = $derived(readHeroes(observation.highlights));
  // Three receipts is what the stage holds at a readable size.
  const evidence = $derived(observation.evidence.slice(0, 3));
  const sources = $derived(distinctSources(evidence));
  const agree = $derived(sources.length >= 2);
  const verdict = $derived.by(() => {
    const names = joinNames(sources.map((s) => sourceLabel(s, platform.words)));
    if (browse) {
      if (playful) return agree ? `${names}: both true at once` : `From ${names}`;
      return agree ? `${names} agree` : `From ${names}`;
    }
    // Played: the sources are named right above, so the seal only says what joining them means.
    const all = sources.length === 2 ? 'Both' : 'All three';
    if (playful) return agree ? `${all} true at once` : 'One source';
    return agree ? `${all} agree` : 'One source';
  });

  let figureEls: HTMLElement[] = $state([]);
  let markEls: HTMLElement[] = $state([]);
  let sealEl: HTMLElement | undefined = $state();
  let rowWidth = $state(0);

  /** Where each receipt's line starts along the row, and the one point they all reach. */
  const braid = $derived.by(() => {
    const n = evidence.length;
    if (!rowWidth || n === 0) return [];
    const gap = 24;
    const cardW = (rowWidth - gap * (n - 1)) / n;
    const mid = rowWidth / 2;
    return evidence.map((_, i) => {
      const x = i * (cardW + gap) + cardW / 2;
      return `M ${x} 0 C ${x} 30, ${mid} 14, ${mid} 44`;
    });
  });

  // Each cue fires its particles once. A plain flag, not state: firing must not re-run the effect.
  const fired = [false, false, false, false, false];
  $effect(() => {
    const at = cue;
    const from = mark?.getBoundingClientRect();
    if (!field || !from) return;
    if (browse) {
      if (at < 4 || fired[4]) return;
      fired[4] = true;
      // A little of the mark's light goes to each receipt, and the seal still sparks: proof, briskly.
      markEls.forEach(
        (el, i) => el && field.stream(from, el.getBoundingClientRect(), 46, delay.card(i))
      );
      if (sealEl) field.burst(sealEl.getBoundingClientRect(), 30, delay.seal + 120);
      return;
    }
    if (at >= 1 && !fired[1]) {
      fired[1] = true;
      figureEls.forEach((el, i) => {
        if (!el) return;
        field.resolveText(el, from, i * 320);
        // The playful number spills: as many little things as it counts, in a heap.
        if (playful && i === 0) {
          field.tumble(el.getBoundingClientRect(), heroes[0]?.value ?? 120, RESOLVE_MS + 150);
        }
      });
    }
    if (at >= 2 && !fired[2]) {
      fired[2] = true;
      markEls.forEach(
        (el, i) => el && field.stream(from, el.getBoundingClientRect(), 130, i * 380)
      );
    }
    if (at >= 4 && !fired[4]) {
      fired[4] = true;
      if (sealEl) field.burst(sealEl.getBoundingClientRect());
    }
  });
</script>

<div class={['receipts', { playful: playful, browse: browse }]}>
  {#if heroes.length}
    <div class={['heroes', { many: heroes.length > 2 }]}>
      {#each heroes as hero, i (i)}
        <div class={['hero', { word: hero.value === null }]}>
          <div class="figure-line">
            <span
              class={[
                'figure rv-bands rv-wait',
                { 'rv-a-land': cue >= 1 && !playful, 'rv-a-wobble': cue >= 1 && playful }
              ]}
              style:--d="{delay.figure(i)}ms"
              bind:this={figureEls[i]}
            >
              {hero.figure}
            </span>{#if hero.unit}<span
                class={['unit rv-wait', { 'rv-a-rise': cue >= 1 }]}
                style:--d="{delay.unit(i)}ms"
              >
                {hero.unit}
              </span>{/if}
          </div>
          {#if hero.label}
            <p class={['label rv-wait', { 'rv-a-rise': cue >= 1 }]} style:--d="{delay.label(i)}ms">
              {hero.label}
            </p>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  <div class="proof" style:--n={evidence.length}>
    <ul
      class="cards"
      style:grid-template-columns="repeat({evidence.length}, minmax(0, 1fr))"
      bind:clientWidth={rowWidth}
    >
      {#each evidence as item, i (i)}
        <li
          class={[
            'card rv-wait',
            { 'rv-a-rise': cue >= 2 && !playful, 'rv-a-drop': cue >= 2 && playful, lit: cue >= 4 }
          ]}
          style:--d="{delay.card(i)}ms"
          style:--tilt={playful ? (i % 2 === 0 ? '-2.4deg' : '2.4deg') : '0deg'}
        >
          <span class="mark" bind:this={markEls[i]}><SourceGlyph source={item.source} /></span>
          <span class="text">
            <span class={browse ? 'rv-eyebrow' : 'source'}>
              {sourceLabel(item.source, platform.words)}
            </span>
            <span class={['detail', { sr: !browse }]}>
              {#each splitNumbers(item.detail) as part, p (p)}{#if part.kind === 'words'}{part.text}{:else}<strong
                    class={{ date: part.kind === 'date' }}
                  >
                    {part.text}
                  </strong>{/if}{/each}
            </span>
          </span>
        </li>
      {/each}
    </ul>

    <svg class="braid" width={rowWidth} height="44" aria-hidden="true">
      <defs>
        <linearGradient id="{uid}-light" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="var(--color-band-1)" />
          <stop offset="0.5" stop-color="var(--color-band-3)" />
          <stop offset="1" stop-color="var(--color-band-4)" />
        </linearGradient>
      </defs>
      {#each braid as d, i (i)}
        <path
          {d}
          pathLength="1"
          class={['thread rv-wait', { 'rv-a-draw': cue >= 3 }]}
          style:--d="{delay.thread}ms"
          stroke="url(#{uid}-light)"
        />
      {/each}
    </svg>

    <div class="verdict">
      <span
        class={['seal rv-wait', { 'rv-a-stamp': cue >= 4 }]}
        style:--d="{delay.seal}ms"
        bind:this={sealEl}
      >
        {#if playful}
          <!-- Two things side by side: not a tick, because nothing here is being confirmed. -->
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M5 9.5c2.3-2.6 4.7 2.6 7 0s4.7 2.6 7 0M5 15.5c2.3-2.6 4.7 2.6 7 0s4.7 2.6 7 0"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
            />
          </svg>
        {:else if agree}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="m5 12.5 4.5 4.5 9.5-10"
              stroke="currentColor"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        {:else}
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <circle cx="5" cy="5" r="4" fill="currentColor" />
          </svg>
        {/if}
      </span>
      <p
        class={['agree rv-wait', { 'rv-eyebrow': browse, plain: !browse, 'rv-a-rise': cue >= 4 }]}
        style:--d="{delay.seal + 140}ms"
      >
        {verdict}
      </p>
      {#if browse}
        <p class={['why rv-wait', { 'rv-a-rise': cue >= 4 }]} style:--d="{delay.seal + 220}ms">
          {whyLine(observation, platform.words)}
        </p>
        {#if share}
          <p class={['share rv-wait', { 'rv-a-rise': cue >= 4 }]} style:--d="{delay.seal + 300}ms">
            <span class="rv-share" style:--share={observation.attention} aria-hidden="true"></span>
            {share}
          </p>
        {/if}
      {/if}
    </div>
  </div>
</div>

<style>
  .receipts {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: space-evenly;
    inline-size: 100%;
    min-block-size: 0;
    /* On a short window the number and its sources still keep a breath between them. */
    gap: 0.9rem;
  }

  .heroes {
    display: flex;
    align-items: flex-start;
    justify-content: center;
    gap: clamp(2.5rem, 7vw, 6.5rem);
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    --fig: clamp(5rem, 19vh, 11.5rem);
  }
  .many .hero {
    --fig: clamp(4rem, 14vh, 8.5rem);
  }
  /* A word is wider than a number, so it is set smaller to hold the same weight. */
  .hero.word {
    --fig: clamp(3.4rem, 11vh, 6.5rem);
  }
  .figure-line {
    display: flex;
    align-items: baseline;
  }
  .figure {
    display: inline-block;
    font-size: var(--fig);
    font-weight: 800;
    line-height: 1;
    letter-spacing: -0.045em;
    font-variant-numeric: tabular-nums;
    /* The glow sits behind the bands, so the number reads as lit, not printed. */
    text-shadow: 0 0 2.5rem color-mix(in oklab, var(--color-band-2) 30%, transparent);
    /* The gradient clips to the glyphs; a little room keeps the last digit's edge inside it. */
    padding-inline-end: 0.04em;
  }
  .unit {
    margin-inline-start: 0.18em;
    font-size: calc(var(--fig) * 0.3);
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--color-content-primary);
  }
  .label {
    margin: 0.35rem 0 0;
    font-size: var(--text-level-3);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--color-content-secondary);
  }

  .proof {
    display: flex;
    flex-direction: column;
    align-items: center;
    inline-size: min(100%, 47rem);
  }
  .cards {
    display: grid;
    gap: 1.5rem;
    inline-size: 100%;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .card {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    padding: 0.95rem 1.1rem;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
    box-shadow: var(--shadow-2);
    transition:
      border-color 700ms ease-out,
      box-shadow 700ms ease-out;
  }
  /* Once the sources have met, each receipt carries a little of the light that joined them. */
  .card.lit {
    border-color: color-mix(in oklab, var(--color-band-2) 46%, var(--color-border-subtle));
    box-shadow:
      var(--shadow-2),
      0 0 1.75rem -0.5rem color-mix(in oklab, var(--color-band-3) 55%, transparent);
  }
  .mark {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 2.6rem;
    block-size: 2.6rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: var(--color-surface-sunken);
    color: var(--color-content-secondary);
    transition:
      color 700ms ease-out,
      border-color 700ms ease-out;
  }
  .lit .mark {
    color: var(--color-band-1);
    border-color: color-mix(in oklab, var(--color-band-1) 50%, transparent);
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-inline-size: 0;
    text-align: start;
  }
  .detail {
    font-size: var(--text-level-4);
    line-height: 1.4;
    color: var(--color-content-secondary);
  }
  .detail strong {
    font-weight: 700;
    color: var(--color-content-primary);
    font-variant-numeric: tabular-nums;
  }
  /* A date is one piece: never "2026-11-" on one line and "23" on the next. */
  .detail strong.date {
    white-space: nowrap;
  }

  .braid {
    display: block;
    overflow: visible;
  }
  .thread {
    fill: none;
    stroke-width: 1.75;
    stroke-linecap: round;
    filter: drop-shadow(0 0 5px color-mix(in oklab, var(--color-band-3) 80%, transparent));
  }

  .verdict {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }
  .seal {
    display: grid;
    place-items: center;
    inline-size: 2.25rem;
    block-size: 2.25rem;
    border-radius: 999px;
    color: var(--color-content-inverted);
    background: linear-gradient(
      135deg,
      var(--color-band-1),
      var(--color-band-2) 55%,
      var(--color-band-3)
    );
    box-shadow:
      0 0 0 5px color-mix(in oklab, var(--color-band-2) 16%, transparent),
      0 0 1.75rem color-mix(in oklab, var(--color-band-2) 60%, transparent);
  }
  .agree {
    margin: 0.8rem 0 0;
    color: var(--color-content-secondary);
  }
  /* Played: two or three words under the seal, in the caption's own voice. */
  .agree.plain {
    margin: 0.7rem 0 0;
    font-size: var(--text-level-3);
    line-height: 1.3;
    font-weight: 700;
    letter-spacing: -0.015em;
    color: var(--color-content-primary);
  }

  /*
   * Played: a source is a glyph and its name, nothing to read twice. The row is only as wide
   * as its sources need, so they sit close under the number and the lines to the seal are short.
   */
  .receipts:not(.browse) .proof {
    inline-size: min(100%, calc(var(--n) * 13.5rem));
  }
  .receipts:not(.browse) .card {
    justify-content: center;
    gap: 0.7rem;
    padding: 0.7rem 1rem;
    border-radius: 999px;
  }
  .receipts:not(.browse) .mark {
    inline-size: 2.25rem;
    block-size: 2.25rem;
  }
  .source {
    font-size: var(--text-level-4);
    line-height: 1.25;
    font-weight: 650;
    letter-spacing: -0.01em;
    white-space: nowrap;
    color: var(--color-content-primary);
  }
  /* A short window: the number gives a little so the seal's words clear the controls. */
  @media (max-height: 700px) {
    .receipts:not(.browse) .hero {
      --fig: clamp(4rem, 14.5vh, 8rem);
    }
    .receipts:not(.browse) .card {
      padding-block: 0.5rem;
    }
    .agree.plain {
      margin-block-start: 0.45rem;
    }
  }
  /* Kept for a screen reader, which is not racing a voice. */
  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* Explored: the figures give a little room back to the column they now share. */
  .browse .hero {
    --fig: clamp(4rem, 15vh, 8.5rem);
  }
  .browse .many .hero {
    --fig: clamp(3.2rem, 11vh, 6.25rem);
  }
  .browse .hero.word {
    --fig: clamp(2.8rem, 9vh, 5rem);
  }
  .browse .heroes {
    gap: clamp(1.75rem, 4vw, 4rem);
  }
  .why {
    margin: 0.4rem 0 0;
    max-inline-size: 32em;
    font-size: var(--text-level-4);
    line-height: 1.45;
    color: var(--color-content-secondary);
    text-wrap: balance;
  }
  .share {
    display: inline-flex;
    align-items: center;
    gap: 0.75rem;
    margin: 0.9rem 0 0;
    font-size: var(--text-level-5);
    color: var(--color-content-muted);
  }
  .share .rv-share {
    inline-size: 9rem;
  }
</style>
