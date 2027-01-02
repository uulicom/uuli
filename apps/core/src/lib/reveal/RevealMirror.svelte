<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { Observation } from '@uuli/contract';
  import type { ChapterView } from './chapters.ts';
  import RevealCaption from './RevealCaption.svelte';
  import { distinctSources, joinNames, sourceLabel } from './sources.ts';

  let {
    chapter,
    observation,
    words,
    spoken,
    cue
  }: {
    chapter: ChapterView;
    observation?: Observation;
    words: string[];
    spoken: number;
    cue: number;
  } = $props();

  const position = $derived(chapter.observations.findIndex((o) => o.id === observation?.id) + 1);
  const sources = $derived(
    joinNames(
      distinctSources(observation?.evidence ?? []).map((s) => sourceLabel(s, platform.words))
    )
  );
</script>

<div class={['reflection', { intro: !observation }]}>
  <div class={['heading rv-wait', { 'rv-a-rise': cue >= 1 }]}>
    <svg viewBox="0 0 96 48" width="96" height="48" fill="none" aria-hidden="true">
      <circle cx="35" cy="24" r="21" stroke="var(--color-band-1)" stroke-width="1.5" />
      <circle cx="61" cy="24" r="21" stroke="var(--color-band-3)" stroke-width="1.5" />
      <path d="M48 7.5Q64 24 48 40.5Q32 24 48 7.5Z" fill="var(--color-band-2)" opacity=".32" />
    </svg>
    {#if observation}
      <p class="rv-eyebrow">The Mirror · {position} of {chapter.observations.length}</p>
    {:else}
      <h2 class="rv-bands">The Mirror</h2>
    {/if}
  </div>
  <RevealCaption {words} {spoken} size="stage" />
  {#if observation && sources}
    <p class={['sources rv-wait', { 'rv-a-fade': cue >= 2 }]}>From {sources}</p>
  {/if}
</div>

<style>
  .reflection {
    display: grid;
    justify-items: center;
    align-content: safe center;
    gap: clamp(0.65rem, 3vh, 2rem);
    block-size: 100%;
    inline-size: 100%;
    overflow-y: auto;
    padding-block: 0.5rem;
    text-align: center;
  }
  .heading {
    display: grid;
    justify-items: center;
    gap: 0.75rem;
  }
  svg {
    inline-size: auto;
    block-size: clamp(1.25rem, 4vh, 2.5rem);
  }
  .intro svg {
    block-size: clamp(2rem, 7vh, 4.5rem);
  }
  h2 {
    margin: 0;
    font-size: min(15vw, 13vh, 7rem);
    line-height: 1.15;
    font-weight: 800;
    letter-spacing: -0.055em;
  }
  .reflection :global(.caption.stage) {
    font-size: clamp(1.25rem, min(3.3vw, 4.1vh), 2.25rem);
    max-inline-size: 32em;
    line-height: 1.32;
    font-weight: 550;
  }
  .intro :global(.caption.stage) {
    max-inline-size: 26em;
    color: var(--color-content-secondary);
  }
  p {
    margin: 0;
    color: var(--color-content-secondary);
  }
  .sources {
    font-size: var(--text-level-5);
  }
</style>
