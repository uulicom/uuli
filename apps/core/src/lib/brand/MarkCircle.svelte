<script lang="ts">
  import { MARK_HEIGHT, MARK_PATH, MARK_WIDTH } from './mark.ts';

  /**
   * The whole Uuli mark on a dark circle, for a small round spot (the pill). The same path as
   * `Logo`, scaled and centred only.
   *
   * - `size` in px is the circle's width.
   * - `label` is the accessible name. Empty makes it decorative, beside words that name it.
   */
  let {
    size = 26,
    label = 'Uuli',
    class: className = ''
  }: { size?: number; label?: string; class?: string } = $props();

  const id = $props.id();
  // The mark takes three quarters of the circle's width, as on the app icon's tile.
  const SIDE = MARK_WIDTH / 0.75;
  const CX = MARK_WIDTH / 2;
  const CY = MARK_HEIGHT / 2;
</script>

<svg
  viewBox="{CX - SIDE / 2} {CY - SIDE / 2} {SIDE} {SIDE}"
  class="block shrink-0 {className}"
  style:inline-size="{size}px"
  style:block-size="{size}px"
  role={label ? 'img' : undefined}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
  focusable="false"
  data-testid="uuli-mark-circle"
>
  <linearGradient id="{id}-orb" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={MARK_WIDTH} y2="0">
    <stop offset="0" class="band-1" />
    <stop offset="0.333" class="band-2" />
    <stop offset="0.667" class="band-3" />
    <stop offset="1" class="band-4" />
  </linearGradient>
  <circle cx={CX} cy={CY} r={SIDE / 2} class="tile" />
  <path d={MARK_PATH} fill="url(#{id}-orb)" />
</svg>

<style>
  .tile {
    fill: var(--color-surface-window);
  }
  .band-1 {
    stop-color: var(--color-band-1);
  }
  .band-2 {
    stop-color: var(--color-mark-orange);
  }
  .band-3 {
    stop-color: var(--color-band-3);
  }
  .band-4 {
    stop-color: var(--color-mark-orchid);
  }
</style>
