<script lang="ts">
  import { MARK_HEIGHT, MARK_PATH, MARK_WIDTH } from './mark.ts';

  /**
   * The Uuli mark, still: the word uuli drawn as an elephant. This is the mark everywhere it
   * repeats. `UuliDraw` is the same mark drawing itself in.
   *
   * - `tone`: `gradient` wears the four brand colours left to right; `ink` takes the text colour around
   *   it (white on the dark window).
   * - `width` in px sets the size; the height follows. On screen the bare mark is never under 48
   *   wide: below that its legs close up. Leave `width` out to size it with a class.
   * - `label` is the accessible name. Empty makes it decorative, beside words that name it.
   */
  let {
    tone = 'gradient',
    width,
    label = 'Uuli',
    class: className = ''
  }: {
    tone?: 'gradient' | 'ink';
    width?: number;
    label?: string;
    class?: string;
  } = $props();

  const id = $props.id();
</script>

<svg
  viewBox="0 0 {MARK_WIDTH} {MARK_HEIGHT}"
  class="block shrink-0 {className}"
  style:inline-size={width ? `${width}px` : undefined}
  role={label ? 'img' : undefined}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
  focusable="false"
  data-testid="uuli-logo"
>
  {#if tone === 'gradient'}
    <linearGradient
      id="{id}-gradient"
      gradientUnits="userSpaceOnUse"
      x1="0"
      y1="0"
      x2={MARK_WIDTH}
      y2="0"
    >
      <stop offset="0" class="band-1" />
      <stop offset="0.333" class="band-2" />
      <stop offset="0.667" class="band-3" />
      <stop offset="1" class="band-4" />
    </linearGradient>
  {/if}
  <path d={MARK_PATH} fill={tone === 'gradient' ? `url(#${id}-gradient)` : 'currentColor'} />
</svg>

<style>
  .band-1 {
    stop-color: var(--color-mark-gold);
  }
  .band-2 {
    stop-color: var(--color-mark-orange);
  }
  .band-3 {
    stop-color: var(--color-mark-pink);
  }
  .band-4 {
    stop-color: var(--color-mark-orchid);
  }
</style>
