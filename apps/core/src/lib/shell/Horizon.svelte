<script module lang="ts">
  // Draw the four silhouettes once. Fine, repeatable variations between the
  // peaks keep their outlines steady when the window resizes or changes theme.
  function ridge(heights: number[], seed: number) {
    const points = ['M0 600'];
    const step = 1000 / (heights.length - 1);
    for (let x = 0; x < 1000; x += 1) {
      const d = x + seed;
      const p =
        Math.max(0, Math.min(999, x + 8 * Math.sin(d * 0.06) + 2 * Math.cos(d * 0.17))) / step;
      const i = Math.floor(p);
      const t = p - i;
      const y = heights[i] * (1 - t) + heights[i + 1] * t;
      const edge = 1.7 * Math.sin(d * 0.29) + 1.2 * Math.cos(d * 0.56) + Math.sin(d * 1.91);
      points.push(`${x} ${Math.round(y + edge)}`);
    }
    return points.join(' ') + ` 1000 ${heights.at(-1)} V600Z`;
  }

  const layers = [
    ridge(
      [
        410, 392, 453, 462, 443, 411, 448, 433, 408, 404, 369, 356, 393, 408, 381, 353, 378, 383,
        340, 318, 342, 332
      ],
      14
    ),
    ridge(
      [
        434, 449, 481, 470, 475, 449, 435, 454, 478, 455, 428, 440, 421, 423, 386, 393, 428, 434,
        385, 400, 352, 347
      ],
      92
    ),
    ridge(
      [
        492, 489, 479, 503, 515, 521, 506, 477, 472, 492, 513, 478, 476, 456, 494, 474, 458, 451,
        378, 409, 427, 399
      ],
      147
    ),
    ridge(
      [
        492, 540, 552, 547, 562, 536, 531, 526, 521, 542, 563, 554, 548, 512, 519, 501, 505, 482,
        480, 456, 461, 482
      ],
      224
    )
  ];
</script>

<div class="horizon" aria-hidden="true">
  <svg viewBox="0 0 1000 600" preserveAspectRatio="none">
    {#each layers as d (d)}
      <path {d} />
    {/each}
  </svg>
</div>

<style>
  /* A sibling behind the sheet, outside every scrolling and interactive surface. */
  .horizon {
    position: fixed;
    z-index: -20;
    inset: 0;
    pointer-events: none;
    background:
      radial-gradient(
        circle at 16% 70%,
        color-mix(in srgb, var(--color-surface-window) 50%, transparent) 1.8%,
        transparent 2%
      ),
      radial-gradient(
        ellipse 41% 41% at 9% 72%,
        color-mix(in srgb, var(--color-horizon-sun) 33%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 53% 34% at 93% 65%,
        color-mix(in srgb, var(--color-horizon-sunset) 30%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 47% 42% at 91% 50%,
        color-mix(in srgb, var(--color-horizon-sky) 27%, transparent),
        transparent
      );
  }

  svg {
    inline-size: 100%;
    block-size: 100%;
    display: block;
    fill: var(--color-horizon-far);
  }
  path:nth-child(2) {
    fill: var(--color-horizon-middle);
  }
  path:nth-child(3) {
    fill: var(--color-horizon-near);
  }
  path:nth-child(4) {
    fill: var(--color-horizon-front);
  }

  /* Haze leaves a clear reading area and fades the foothills into the window. */
  .horizon::after {
    content: '';
    position: absolute;
    inset: 0;
    background:
      linear-gradient(transparent 74%, var(--color-surface-window) 94%),
      radial-gradient(ellipse 60% 67% at 32% 45%, var(--color-surface-window) 19%, transparent),
      radial-gradient(
        ellipse 48% 18% at 9% 82%,
        color-mix(in srgb, var(--color-horizon-sun) 12%, transparent),
        transparent
      ),
      color-mix(in srgb, var(--color-surface-window) 31%, transparent);
  }

  @media print,
    (forced-colors: active),
    (prefers-contrast: more),
    (prefers-reduced-transparency: reduce) {
    .horizon {
      display: none;
    }
  }
</style>
