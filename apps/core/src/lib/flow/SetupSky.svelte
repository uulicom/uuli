<div class="sky" aria-hidden="true">
  <svg width="100%" height="100%" viewBox="0 0 1200 780" preserveAspectRatio="xMidYMid slice">
    {#each Array(130) as _, i (i)}
      <circle
        cx={(i * 743.31) % 1200}
        cy={(i * i * 19.017 + 56) % 780}
        r={i % 9 === 0 ? 1.5 : 0.85}
        opacity={0.18 + (i % 7) * 0.057}
      />
    {/each}
    <g transform="rotate(-14 600 390)">
      {#each [540, 630, 734] as radius, i (radius)}
        <ellipse
          cx="600"
          cy="390"
          rx={radius}
          ry={radius * 0.576}
          stroke-dasharray={i === 1 ? '1 6' : undefined}
        />
        <circle cx={600 - radius * 0.766} cy={390 - radius * 0.37} r="2.7" />
        <circle cx={600 + radius * 0.766} cy={390 + radius * 0.37} r="2.2" />
      {/each}
    </g>
  </svg>
</div>

<style>
  .sky {
    position: fixed;
    inset: 0;
    pointer-events: none;
    overflow: clip;
    background:
      radial-gradient(
        ellipse 50% 65% at 11% 25%,
        color-mix(in srgb, var(--color-band-4) 16%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 46% 70% at 90% 68%,
        color-mix(in srgb, var(--color-band-3) 10%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 40% 35% at 50% 0%,
        color-mix(in srgb, var(--color-band-2) 9%, transparent),
        transparent
      );
  }
  svg {
    fill: var(--color-content-secondary);
    mask-image: radial-gradient(ellipse, transparent 23%, black 72%);
  }
  svg > circle:nth-child(9n + 1) {
    fill: var(--color-band-1);
  }
  ellipse {
    fill: none;
    stroke: var(--color-content-secondary);
    opacity: 0.12;
  }
  g circle {
    fill: var(--color-band-1);
    opacity: 0.6;
  }
</style>
