<script lang="ts">
  import { onMount } from 'svelte';
  import { fade } from 'svelte/transition';
  import { attentionWords, things, type ChapterView } from './chapters.ts';
  import type { Field } from './field.ts';
  import { fixes, lineText, loadFixes } from './fixes.svelte.ts';
  import RevealReceipts from './RevealReceipts.svelte';
  import RevealQuestion from './RevealQuestion.svelte';
  import RevealWrong from './RevealWrong.svelte';

  /**
   * One chapter, opened: everything Uuli found on this side of the person,
   * said or not, each with the same proof the played reveal showed. It keeps
   * the summary's frame (the small mark in the corner, who on the left, what on
   * the right) so opening a chapter reads as leaning in, not as leaving.
   *
   * The left column is the chapter and the list of what is inside; the right
   * is the one being looked at. Stepping is the player's job (arrow keys and
   * the buttons in its capsule); this component only shows where it is.
   *
   * Each line can be marked wrong, and a line the user corrected shows their words over it.
   */
  let {
    chapters,
    chapter: c,
    observation: o,
    field = undefined,
    mark = undefined,
    onpick,
    onback
  }: {
    chapters: ChapterView[];
    /** Which chapter is open, and which of its observations is on the stage. */
    chapter: number;
    observation: number;
    field?: Field;
    mark?: HTMLElement;
    onpick: (chapter: number, observation: number) => void;
    onback: () => void;
  } = $props();

  const chapter = $derived(chapters[c]);
  const observation = $derived(chapter.observations[o]);
  const words = $derived(attentionWords(chapter.attention));

  let back: HTMLButtonElement | undefined = $state();
  // The way back is the first thing a keyboard reaches, and Escape does the same from anywhere.
  onMount(() => {
    back?.focus({ preventScroll: true });
    void loadFixes();
  });
</script>

<div class="explore">
  <button type="button" class="back rv-a-fade" bind:this={back} onclick={onback}>
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M19 12H5m5.5-6-6 6 6 6"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    All chapters
  </button>

  {#key chapter.id}
    <section class="side" aria-labelledby="rv-chapter" in:fade={{ duration: 260 }}>
      <p class="rv-eyebrow rv-a-fade" style:--d="120ms">
        Chapter {c + 1} of {chapters.length}
      </p>
      <h1 id="rv-chapter" class="rv-bands rv-a-rise">{chapter.title}</h1>
      {#if chapter.subtitle}
        <p class="sub rv-a-rise" style:--d="80ms">{chapter.subtitle}</p>
      {/if}
      {#if words}
        <p class="measure rv-a-rise" style:--d="160ms">
          <span class="rv-share" style:--share={chapter.attention} aria-hidden="true"></span>
          {words}
        </p>
      {/if}

      <ol class="inside" aria-label="{things(chapter.observations.length)} in this chapter">
        {#each chapter.observations as item, i (item.id)}
          <li class="rv-a-rise" style:--d="{220 + i * 60}ms">
            <button
              type="button"
              class:on={i === o}
              aria-current={i === o ? 'true' : undefined}
              onclick={() => onpick(c, i)}
            >
              <span class="n" aria-hidden="true">{i + 1}</span>
              <span class="text" class:fixed={!!fixes.by[item.id]}>{lineText(item)}</span>
            </button>
          </li>
        {/each}
      </ol>
    </section>
  {/key}

  <section class="stage" aria-live="polite" aria-atomic="true">
    {#key observation.id}
      <div class="one" in:fade={{ duration: 220 }}>
        <p class="rv-eyebrow rv-a-fade">{o + 1} of {chapter.observations.length}</p>
        <h2 class="rv-a-rise" class:fixed={!!fixes.by[observation.id]?.words}>
          {lineText(observation)}
        </h2>
        <RevealQuestion {observation} />
        <RevealWrong {observation} />
        <RevealReceipts {observation} cue={4} {field} {mark} browse />
      </div>
    {/key}
  </section>
</div>

<style>
  /* A line the user corrected shows what they told Uuli in its place. */
  h2.fixed,
  .text.fixed {
    font-style: italic;
  }
  .explore {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
    gap: clamp(1.5rem, 3.5vw, 3.5rem);
    padding: 0 clamp(2rem, 4vw, 4rem) 4.75rem;
  }

  /* Beside the small mark, where the summary says whose picture this is. */
  .back {
    position: absolute;
    inset-block-start: calc(var(--mark-top) + var(--mark-size) / 2 - 1.125rem);
    inset-inline-start: calc(var(--mark-start) + var(--mark-size) + 0.6rem);
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    block-size: 2.25rem;
    padding-inline: 0.7rem 0.9rem;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--color-action-quiet-label);
    font: inherit;
    font-size: var(--text-level-5);
    font-weight: 600;
    cursor: pointer;
    transition:
      color var(--motion-fast) ease-out,
      background-color var(--motion-fast) ease-out;
  }
  .back:hover {
    color: var(--color-content-primary);
    background: color-mix(in oklab, var(--color-content-primary) 9%, transparent);
  }

  .side {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-block-size: 0;
    padding-block-start: calc(var(--mark-top) + var(--mark-size) + 2.25rem);
  }
  h1 {
    margin: 0.6rem 0 0;
    font-size: clamp(1.9rem, 1.4vw + 2vh, 2.9rem);
    line-height: 1.08;
    font-weight: 800;
    letter-spacing: -0.035em;
    text-wrap: balance;
    /* The gradient clips to the glyphs; a little room keeps a descender inside it. */
    padding-block-end: 0.08em;
  }
  .sub {
    margin: 0.7rem 0 0;
    font-size: var(--text-level-3);
    line-height: 1.4;
    font-weight: 500;
    color: var(--color-content-secondary);
    text-wrap: pretty;
  }
  .measure {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    align-self: stretch;
    margin: 1.4rem 0 0;
    font-size: var(--text-level-5);
    color: var(--color-content-muted);
  }

  .inside {
    display: flex;
    flex-direction: column;
    align-self: stretch;
    gap: 0.15rem;
    min-block-size: 0;
    margin: 1.5rem 0 0;
    /* Room for the focus ring, which the scroll box would otherwise clip. */
    margin-inline: -0.35rem;
    padding: 0.35rem;
    list-style: none;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--color-border-subtle) transparent;
  }
  .inside button {
    position: relative;
    display: flex;
    align-items: baseline;
    gap: 0.8rem;
    inline-size: 100%;
    padding-block: 0.6rem;
    padding-inline: 0.9rem 0.8rem;
    border: 0;
    border-radius: var(--radius-12);
    background: transparent;
    color: var(--color-content-secondary);
    font: inherit;
    font-size: var(--text-level-4);
    line-height: 1.35;
    font-weight: 500;
    text-align: start;
    cursor: pointer;
    transition:
      color var(--motion-fast) ease-out,
      background-color var(--motion-fast) ease-out;
  }
  .inside button:hover {
    color: var(--color-content-primary);
    background: color-mix(in oklab, var(--color-content-primary) 6%, transparent);
  }
  .inside button.on {
    color: var(--color-content-primary);
    font-weight: 700;
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
    box-shadow: inset 0 0 0 1px var(--color-border-subtle);
  }
  /* The one being looked at carries a short stroke of the bands, as a lit receipt does. */
  .inside button.on::before {
    content: '';
    position: absolute;
    inset-block: 0.7rem;
    inset-inline-start: 0;
    inline-size: 3px;
    border-radius: 999px;
    background: linear-gradient(var(--color-band-1), var(--color-band-3));
  }
  .n {
    flex: none;
    inline-size: 1ch;
    font-size: var(--text-level-6);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--color-content-muted);
  }

  .stage {
    position: relative;
    min-block-size: 0;
  }
  .one {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-block: 3.25rem 0.5rem;
    text-align: center;
  }
  h2 {
    margin: 0.6rem 0 0;
    max-inline-size: 22em;
    /* Two lines are held, so the proof below never moves from one claim to the next. */
    min-block-size: 2.4em;
    font-size: clamp(1.5rem, 1.1vw + 1.7vh, 2.2rem);
    line-height: 1.2;
    font-weight: 700;
    letter-spacing: -0.022em;
    text-wrap: balance;
  }
</style>
