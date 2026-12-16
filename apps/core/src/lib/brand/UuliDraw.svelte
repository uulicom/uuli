<script lang="ts">
  import './draw.css';
  import { DRAW_BODY, DRAW_BOX, DRAW_LI, MARK_WIDTH } from './mark.ts';

  /**
   * The Uuli mark drawing itself in: from the trunk tip over the back, both U's, the l and the
   * i, and last the eye, which springs out and lands. Use it only where the moment means
   * something (Uuli arriving, Uuli at work); everywhere else the mark is the still `Logo`.
   *
   * - `loop` off: it draws once and stays. On: it draws, holds, lets go and draws again, for as
   *   long as Uuli is working.
   * - `playing` off shows the finished mark. A person who asked for less motion always gets that.
   */
  let {
    loop = false,
    playing = true,
    width,
    label = 'Uuli',
    class: className = ''
  }: {
    loop?: boolean;
    playing?: boolean;
    width?: number;
    label?: string;
    class?: string;
  } = $props();

  const id = $props.id();
</script>

<svg
  viewBox={DRAW_BOX}
  class="block shrink-0 {className}"
  class:playing
  class:loop
  style:inline-size={width ? `${width}px` : undefined}
  role={label ? 'img' : undefined}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
  focusable="false"
  data-testid="uuli-draw"
>
  <linearGradient
    id="{id}-gradient"
    gradientUnits="userSpaceOnUse"
    x1="16"
    y1="0"
    x2={16 + MARK_WIDTH}
    y2="0"
  >
    <stop offset="0" class="band-1" />
    <stop offset="0.333" class="band-2" />
    <stop offset="0.667" class="band-3" />
    <stop offset="1" class="band-4" />
  </linearGradient>
  <g class="whole">
    <path class="body" d={DRAW_BODY} stroke="url(#{id}-gradient)" />
    <path class="li" d={DRAW_LI} stroke="url(#{id}-gradient)" />
    <circle class="eye" r="5" />
  </g>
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

  path {
    fill: none;
    stroke-width: 8;
    stroke-linecap: round;
  }
  .body {
    stroke-dasharray: 386.4 406.4;
  }
  .li {
    stroke-dasharray: 106.5 126.5;
  }
  /* The eye sits where the gradient is a tenth of the way from pink to violet. */
  .eye {
    fill: color-mix(in srgb, var(--color-mark-pink) 90.4%, var(--color-mark-orchid));
    transform: translate(118px, 18px);
  }

  /* Once: the parts play through and keep their last frame. */
  .playing .body {
    animation:
      uuli-mark-body 5.6s linear both,
      uuli-mark-show-body 5.6s step-end both;
  }
  .playing .li {
    animation:
      uuli-mark-li 5.6s linear both,
      uuli-mark-show-li 5.6s step-end both;
  }
  .playing .eye {
    animation:
      uuli-mark-eye 5.6s linear both,
      uuli-mark-show-eye 5.6s step-end both;
  }
  .playing.loop :is(.body, .li, .eye) {
    animation-iteration-count: infinite;
  }
  .playing.loop .whole {
    animation: uuli-mark-fade 5.6s linear infinite;
  }

  @media (prefers-reduced-motion: reduce) {
    .playing :is(.whole, .body, .li, .eye) {
      animation: none;
    }
  }
</style>
