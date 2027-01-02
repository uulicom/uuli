<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { onMount } from 'svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import { starterFaces } from '#lib/chats/starter-faces.ts';
  import { still } from '#lib/ui/motion.ts';

  let { hud, done }: { hud: boolean; done: () => void } = $props();
  const [mira, leo, byte, scout] = starterFaces();
  const faces = [mira, byte, scout, leo];
  let reduced = $state(still);
  const colors = [
    'mark-gold',
    'mark-pink',
    'mark-orchid',
    'mark-orange',
    'accent-label',
    'status-success',
    'status-busy'
  ];
  onMount(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => (reduced = motion.matches);
    sync();
    motion.addEventListener('change', sync);
    const end = setTimeout(done, 3850);
    return () => {
      clearTimeout(end);
      motion.removeEventListener('change', sync);
    };
  });

  function pop(node: HTMLElement) {
    // Two fans, with the center clear for the message.
    for (let i = 0; i < 104; i++) {
      const bit = document.createElement('i');
      const side = i % 2 ? 1 : -1;
      const start = side * 115;
      const x = start + side * (Math.random() * 320 - 230);
      const peak = -(hud ? 85 : 100 + Math.random() * 115);
      const move = (dx: number, dy: number, spin = 0) =>
        `translate(${dx}px,${dy}px) rotate(${spin}deg)`;
      bit.style.background = 'var(--color-' + colors[i % colors.length] + ')';
      bit.style.borderRadius = i % 4 ? '1px' : '50%';
      node.append(bit);
      bit.animate(
        [
          { transform: move(start, 0), opacity: 0 },
          { opacity: 1, offset: 0.08 },
          { transform: move(x, peak, 360), offset: 0.42, easing: 'ease-in' },
          { opacity: 1, offset: 0.68 },
          { transform: move(x * 1.2, 60, 750), opacity: 0 }
        ],
        {
          duration: 1050 + Math.random() * 760,
          delay: Math.random() * 240,
          easing: 'ease-out',
          fill: 'both'
        }
      );
    }
  }
</script>

<div
  class="pointer-events-none {hud
    ? 'relative mx-auto pt-20 pb-4'
    : 'fixed end-5 inset-be-5 z-40'} w-[21rem] max-w-[calc(100vw-2.5rem)]"
  role="status"
>
  <div
    class="thanks shadow-2 border border-border-control rounded-20 text-center relative pt-6 pb-4"
  >
    {#if !reduced}<div class="burst" {@attach fromAction(pop)} aria-hidden="true"></div>{/if}
    <div class="faces flex justify-center absolute start-0 end-0" aria-hidden="true">
      {#each faces as agent, i}
        <span
          class="ring-2 ring-surface-card rounded-full shadow-1"
          style:rotate={-12 + 8 * i + 'deg'}
          style:translate={'0 ' + (i === 0 || i === 3 ? 10 : 0) + 'px'}
          style:animation-delay={i * 85 + 'ms'}
        >
          <AgentFace {agent} size={58} />
        </span>
      {/each}
    </div>
    <strong class="block font-bold">THANK YOU!</strong>
    <p class="text-small text-content-primary">From all of us at Uuli 💜</p>
  </div>
</div>

<style>
  .thanks {
    background: linear-gradient(115deg, var(--color-surface-card), var(--color-accent-surface));
  }
  .faces {
    inset-block-start: -3.75rem;
    gap: 5px;
  }
  strong {
    font-size: clamp(1.65rem, 9vw, 2.4rem);
    letter-spacing: -0.045em;
    line-height: 1.25;
    background: linear-gradient(
      100deg,
      var(--color-accent-label) 22%,
      var(--color-mark-pink) 65%,
      var(--color-mark-orange) 83%
    );
    background-clip: text;
    color: transparent;
  }
  .burst {
    position: absolute;
    inset-inline-start: 50%;
    inset-block-start: 0;
  }
  .burst :global(i) {
    position: absolute;
    inline-size: 9px;
    block-size: 5px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .faces span {
      animation: cheer calc(var(--motion-step) * 12) ease-out both;
    }
  }
  @keyframes cheer {
    0% {
      transform: translateY(38px) scale(0.35);
      opacity: 0;
    }
    55% {
      transform: translateY(-9px) scale(1.1);
      opacity: 1;
    }
    80% {
      transform: translateY(3px) scale(0.97);
    }
    100% {
      transform: translateY(0) scale(1);
    }
  }
</style>
