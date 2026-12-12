<script lang="ts">
  /**
   * The words of one beat. The whole line is laid out from the start, so
   * nothing reflows, and each word comes into focus as it is spoken (or as it
   * would be, with the sound off). It is real text: a screen reader gets the
   * full sentence once, when the beat arrives.
   */
  let {
    words,
    spoken,
    name = undefined,
    size = 'hero'
  }: {
    words: string[];
    /** How many words have been said so far. */
    spoken: number;
    /** The person's first name: lit in the bands where the script says it. */
    name?: string;
    /** `hero` when the words are the whole stage; `stage` when receipts share it. */
    size?: 'hero' | 'stage';
  } = $props();

  const bare = (w: string) => w.replace(/[^\p{L}\p{N}'-]/gu, '').toLowerCase();
  const isName = (w: string) => !!name && bare(w) === name.toLowerCase();
</script>

<p class="caption {size}" aria-live="polite">
  {#each words as word, i (i)}
    <span
      class="word"
      class:on={i < spoken}
      class:rv-bands={isName(word)}
      class:name={isName(word)}
    >
      {word}
    </span>{' '}
  {/each}
</p>

<style>
  .caption {
    margin: 0;
    font-weight: 600;
    letter-spacing: -0.022em;
    text-wrap: balance;
    text-align: center;
    color: var(--color-content-primary);
  }
  .hero {
    font-size: clamp(1.9rem, 2.2vw + 2.4vh, 3.4rem);
    line-height: 1.16;
    max-inline-size: 21em;
  }
  .stage {
    font-size: clamp(1.5rem, 1.3vw + 1.9vh, 2.4rem);
    line-height: 1.2;
    max-inline-size: 27em;
  }
  .word {
    display: inline-block;
    opacity: 0;
    transition: opacity 420ms ease-out;
  }
  .word.on {
    opacity: 1;
  }
  .name {
    font-weight: 800;
  }
  @media (prefers-reduced-motion: no-preference) {
    .word {
      filter: blur(7px);
      translate: 0 0.22em;
      transition:
        opacity 420ms ease-out,
        filter 420ms ease-out,
        translate 520ms var(--ease-out-soft);
    }
    .word.on {
      filter: blur(0);
      translate: 0 0;
    }
  }
</style>
