<script lang="ts">
  import type { WelcomeAgent } from '#lib/api.ts';
  import Horizon from '#lib/shell/Horizon.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import { profileOrbit } from './profile-orbit.ts';
  import type { Snippet } from 'svelte';
  let {
    visible,
    connections,
    primaryKey,
    highlight,
    busy,
    zap,
    emblem
  }: {
    visible: { agent: WelcomeAgent; key: string }[];
    connections: Record<string, boolean>;
    primaryKey: string;
    highlight: string;
    busy: string;
    zap: string;
    emblem: Snippet<[WelcomeAgent, boolean]>;
  } = $props();
  const id = $props.id();
  const nodes = $derived(profileOrbit(visible.length));
</script>

<div class={['scene', { lit: !!connections[primaryKey] }]} aria-hidden="true">
  <Horizon />
  <div class="system">
    <svg viewBox="0 0 400 400" class="lines">
      <defs>
        <linearGradient id={id + '-light'} gradientUnits="userSpaceOnUse" x1="40" x2="360">
          <stop stop-color="var(--color-mark-gold)" /><stop
            offset=".35"
            stop-color="var(--color-mark-orange)"
          />
          <stop offset=".66" stop-color="var(--color-mark-pink)" /><stop
            offset="1"
            stop-color="var(--color-mark-orchid)"
          />
        </linearGradient>
      </defs>
      <g class="rings">
        <circle cx="200" cy="200" r="154" />
        <circle cx="200" cy="200" r="89" />
        <circle cx="200" cy="200" r="100" stroke-dasharray="1 7" />
      </g>
      <g class="stars">
        {#if zap}
          <circle
            class="ripple"
            cx="200"
            cy="200"
            r="92"
            fill="none"
            stroke={'url(#' + id + '-light)'}
          />
        {/if}
        {#each Array(43) as _, i}
          {const r = $derived(78 + ((i * 31) % 120))}
          <g transform="translate({200 + r * Math.cos(i * 2.4)} {200 + r * Math.sin(i * 2.4)})">
            {#if i % 7 === 0}
              <path
                d="M0 -5 Q0 0 5 0 Q0 0 0 5 Q0 0 -5 0 Q0 0 0 -5"
                style:animation-delay={-i * 0.43 + 's'}
              />
            {:else}
              <circle r={i % 3 === 0 ? 1.6 : 0.95} />
            {/if}
          </g>
        {/each}
      </g>
      {#each visible as { key }, i (key)}
        {const node = $derived(nodes[i])}
        <path
          d={node.path}
          fill="none"
          class={['guide', { near: highlight === key, live: connections[key], draw: zap === key }]}
          stroke={connections[key] ? 'url(#' + id + '-light)' : undefined}
          pathLength="1"
        />
        {#if zap === key || (connections[key] && highlight === key)}
          {#each [0, 60, 120] as delay}
            <path class="spark" d={node.path} pathLength="1" style:animation-delay={delay + 'ms'} />
          {/each}
        {/if}
      {/each}
    </svg>
    <div class={['center', { bloom: !!zap }]}><UuliDraw /></div>
    {#each visible as { key, agent }, i (key)}
      {const node = $derived(nodes[i])}
      <div
        class={[
          'node',
          {
            near: highlight === key,
            waiting: busy === key && !zap,
            primary: connections[key] && primaryKey === key
          }
        ]}
        style:left={node.x / 4 + '%'}
        style:top={node.y / 4 + '%'}
      >
        {@render emblem(agent, !!connections[key])}
      </div>
    {/each}
  </div>
</div>

<style>
  .scene {
    isolation: isolate;
    transform: translateZ(0);
    overflow: hidden;
    position: relative;
    display: grid;
    place-items: center;
    pointer-events: none;
    background: var(--color-surface-window);
    container-type: size;
  }
  .scene :global(.horizon)::after {
    opacity: 0.48;
  }
  .scene::before {
    content: '';
    position: absolute;
    inset: 0;
    background: radial-gradient(
      ellipse 58% 37% at 53% 46%,
      color-mix(in srgb, var(--color-accent) 9%, transparent),
      transparent
    );
  }
  .scene::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    background:
      radial-gradient(
        ellipse 38% 29% at 40% 48%,
        color-mix(in srgb, var(--color-mark-gold) 15%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 50% 37% at 61% 44%,
        color-mix(in srgb, var(--color-mark-pink) 13%, transparent),
        transparent
      ),
      radial-gradient(
        ellipse 43% 35% at 72% 37%,
        color-mix(in srgb, var(--color-mark-orchid) 13%, transparent),
        transparent
      );
    opacity: 0;
  }
  .scene.lit::after {
    opacity: 1;
  }
  .system {
    position: relative;
    inline-size: min(92cqw, 78cqh, 33rem);
    aspect-ratio: 1;
    translate: 0 -6%;
  }
  .lines {
    inline-size: 100%;
    block-size: 100%;
    overflow: visible;
  }
  .rings {
    fill: none;
    stroke: var(--color-accent);
    opacity: 0.16;
  }
  .stars {
    fill: var(--color-accent-label);
    opacity: 0.44;
  }
  .center,
  .node {
    position: absolute;
    translate: -50% -50%;
    display: grid;
    place-items: center;
  }
  .center {
    left: 50%;
    top: 50%;
    inline-size: 28%;
    filter: drop-shadow(0 5px 15px color-mix(in srgb, var(--color-mark-pink) 20%, transparent));
  }
  .center :global(svg) {
    inline-size: 100%;
  }
  .node {
    --badge-size: 78%;
    inline-size: 14%;
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--color-surface-page);
    box-shadow:
      var(--shadow-1),
      0 8px 26px color-mix(in srgb, var(--color-accent) 9%, transparent);
    border: 1px solid var(--color-border-subtle);
  }
  .primary {
    box-shadow:
      0 0 0 4px var(--color-surface-window),
      0 0 0 5px var(--color-accent-line),
      0 0 28px var(--color-accent-surface);
  }
  .near,
  .waiting {
    border-color: var(--color-accent);
  }
  .guide {
    stroke-width: 1.6;
  }
  .guide:not(.live) {
    stroke: var(--color-content-muted);
    stroke-dasharray: 0.01 0.055;
    stroke-linecap: round;
    opacity: 0.42;
  }
  .guide.near:not(.live) {
    stroke: var(--color-accent);
    opacity: 1;
  }
  .guide.live {
    stroke-width: 2;
  }
  .ripple {
    transform-origin: center;
    opacity: 0;
  }
  .spark {
    fill: none;
    stroke: var(--color-accent-label);
    stroke-width: 4;
    stroke-linecap: round;
    stroke-dasharray: 0.01 1;
    stroke-dashoffset: 1;
    opacity: 0;
    filter: drop-shadow(0 0 3px var(--color-accent));
  }
  @media (prefers-reduced-motion: no-preference) {
    .scene::after {
      transition: opacity 900ms var(--ease-out-soft);
    }
    .ripple {
      animation: ripple 360ms 130ms ease-out;
    }
    .node {
      transition:
        scale var(--motion-base),
        box-shadow var(--motion-base);
    }
    .node.near {
      scale: 1.1;
    }
    .stars path {
      animation: twinkle 4s ease-in-out infinite;
    }
    .waiting {
      animation: waiting 1.5s ease-in-out infinite;
    }
    .draw {
      stroke-dasharray: 1;
      animation: charge 420ms var(--ease-out-soft);
    }
    .spark {
      animation: flow 330ms ease-in-out both;
    }
    .bloom {
      animation: bloom 490ms var(--ease-out-soft);
    }
  }
  @keyframes twinkle {
    50% {
      opacity: 0.18;
    }
  }
  @keyframes waiting {
    50% {
      box-shadow: 0 0 0 8px var(--color-accent-surface);
    }
  }
  @keyframes charge {
    from {
      stroke-dashoffset: 1;
    }
  }
  @keyframes ripple {
    from {
      opacity: 1;
      scale: 0.6;
    }
    to {
      opacity: 0;
      scale: 1.65;
    }
  }
  @keyframes flow {
    from {
      stroke-dashoffset: -0.15;
    }
    20%,
    80% {
      opacity: 1;
    }
    to {
      stroke-dashoffset: -1;
    }
  }
  @keyframes bloom {
    65% {
      scale: 1.09;
      filter: drop-shadow(0 0 18px color-mix(in srgb, var(--color-mark-orange) 50%, transparent));
    }
  }
  @media (max-width: 760px) {
    .system {
      translate: 0;
      inline-size: min(62cqw, 100cqh);
    }
  }
</style>
