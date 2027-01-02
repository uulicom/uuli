<script lang="ts">
  import { attentionWords, things, type ChapterView } from './chapters.ts';
  import { RESOLVE_MS, type Field } from './field.ts';

  /**
   * A chapter's title card: the turn in the story. It is short on purpose.
   *
   *   cue 1  the chapter title appears
   *   cue 2  the subtitle, and where this chapter sits in the person's attention
   *   cue 3  how much is inside
   *
   * Attention is drawn as one thin line cut into the chapters, this one lit:
   * a measure to read, not a score. The words under it say "about".
   */
  let {
    chapter,
    chapters,
    cue,
    field = undefined,
    mark = undefined
  }: {
    chapter: ChapterView;
    /** Every chapter, strongest first, so this one can be placed among them. */
    chapters: ChapterView[];
    cue: number;
    field?: Field;
    mark?: HTMLElement;
  } = $props();

  const at = $derived(chapters.findIndex((c) => c.id === chapter.id));
  const measured = $derived(chapters.filter((c) => c.attention !== undefined));
  const total = $derived(measured.reduce((sum, c) => sum + (c.attention ?? 0), 0));
  /** What no chapter accounts for, left dark at the end of the line so the lit part stays honest. */
  const rest = $derived(Math.max(0, 1 - total));
  const words = $derived(attentionWords(chapter.attention));

  let titleEl: HTMLElement | undefined = $state();
  let nowEl: HTMLElement | undefined = $state();

  // Each cue fires its particles once. A plain flag, not state: firing must not re-run the effect.
  const fired = [false, false, false];
  $effect(() => {
    const reached = cue;
    const from = mark?.getBoundingClientRect();
    if (!field || !from) return;
    if (reached >= 1 && !fired[1]) {
      fired[1] = true;
      if (titleEl) field.resolveText(titleEl, from, 120);
    }
    if (reached >= 2 && !fired[2]) {
      fired[2] = true;
      if (nowEl) field.stream(from, nowEl.getBoundingClientRect(), 70, 180);
    }
  });
</script>

<!-- Read out once when the card arrives, as the caption is: the title is the news here. -->
<div class="chapter" aria-live="polite">
  <p class={['rv-eyebrow rv-wait', { 'rv-a-fade': cue >= 1 }]}>
    Chapter {at + 1} of {chapters.length}
  </p>
  <h2
    class={['title rv-bands rv-wait', { 'rv-a-land': cue >= 1 }]}
    style:--d="{RESOLVE_MS - 300}ms"
    style:--chars={Math.max(8, chapter.title.length)}
    bind:this={titleEl}
  >
    {chapter.title}
  </h2>
  {#if chapter.subtitle}
    <p class={['sub rv-wait', { 'rv-a-rise': cue >= 2 }]}>{chapter.subtitle}</p>
  {/if}

  {#if words}
    <div class={['line rv-wait', { 'rv-a-fade': cue >= 2 }]} aria-hidden="true">
      {#each measured as c (c.id)}
        {#if c.id === chapter.id}
          <span class="part now" style:flex-grow={c.attention} bind:this={nowEl}>
            <span class={['lit rv-wait', { 'rv-a-grow': cue >= 2 }]} style:--d="420ms"></span>
          </span>
        {:else}
          <span class={['part', { told: chapters.indexOf(c) < at }]} style:flex-grow={c.attention}
          ></span>
        {/if}
      {/each}
      {#if rest > 0.005}<span class="part rest" style:flex-grow={rest}></span>{/if}
    </div>
  {/if}

  <p class={['inside rv-wait', { 'rv-a-rise': cue >= 3 }]}>
    {#if words}<span>{words}</span>{/if}
    <span>{things(chapter.observations.length)} inside</span>
  </p>
</div>

<style>
  .chapter {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    inline-size: 100%;
    min-block-size: 0;
    /* The title sits a little above the middle of what is left, where the eye already is. */
    padding-block-end: 6vh;
    text-align: center;
  }
  .title {
    margin: 0.35rem 0 0;
    /* One line always: the dots write it as one stroke, so it is sized to fit rather than wrapped. */
    white-space: nowrap;
    font-size: min(clamp(3.2rem, 12vh, 7rem), calc(84vw / (var(--chars) * 0.52)));
    font-weight: 800;
    /* Tall enough to hold a descender: the bands only paint inside the line box. */
    line-height: 1.3;
    letter-spacing: -0.045em;
    text-shadow: 0 0 2.5rem color-mix(in oklab, var(--color-band-2) 30%, transparent);
    padding-inline-end: 0.04em;
  }
  .sub {
    margin: 0.35rem 0 0;
    max-inline-size: 30em;
    font-size: clamp(1.15rem, 0.6vw + 1.4vh, 1.6rem);
    line-height: 1.35;
    font-weight: 500;
    color: var(--color-content-secondary);
    text-wrap: balance;
  }

  .line {
    display: flex;
    gap: 3px;
    inline-size: min(100%, 30rem);
    margin-block-start: 2.5rem;
  }
  .part {
    flex-basis: 0;
    block-size: 4px;
    min-inline-size: 3px;
    border-radius: 999px;
    background: color-mix(in oklab, var(--color-content-primary) 15%, transparent);
  }
  /* Already told: a little brighter, the way the progress bar marks what is behind. */
  .part.told {
    background: color-mix(in oklab, var(--color-content-primary) 42%, transparent);
  }
  .part.rest {
    background: color-mix(in oklab, var(--color-content-primary) 6%, transparent);
  }
  .lit {
    display: block;
    block-size: 100%;
    border-radius: inherit;
    background: linear-gradient(
      90deg,
      var(--color-band-1),
      var(--color-band-2) 40%,
      var(--color-band-3) 75%,
      var(--color-band-4)
    );
    box-shadow: 0 0 0.9rem color-mix(in oklab, var(--color-band-2) 70%, transparent);
    transform-origin: 0 50%;
  }
  .lit:dir(rtl) {
    transform-origin: 100% 50%;
  }

  .inside {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    margin: 0.9rem 0 0;
    font-size: var(--text-level-4);
    font-weight: 500;
    color: var(--color-content-muted);
  }
  .inside span + span::before {
    content: '';
    display: inline-block;
    inline-size: 3px;
    block-size: 3px;
    margin-inline: 0.7rem;
    border-radius: 999px;
    background: currentColor;
    vertical-align: middle;
  }
</style>
