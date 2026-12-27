<script lang="ts">
  import { backOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';
  import { ms } from './motion.ts';
  import { dismiss, toast, toasts } from './toast.svelte.ts';
  import { runUndo } from './undo.ts';

  // How far above the window's bottom the toasts sit when a page names an element to clear;
  // null keeps the class's place.
  let lift = $state<number | null>(null);

  $effect(() => {
    const above = toasts.above;
    if (!above) {
      lift = null;
      return;
    }
    const measure = () => (lift = innerHeight - above.getBoundingClientRect().top + 8);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(above);
    addEventListener('resize', measure);
    return () => {
      seen.disconnect();
      removeEventListener('resize', measure);
    };
  });
</script>

<!--
  The Undo line. It rises with a small spring, and while Undo is on offer a hairline runs out
  under it, so how long the offer lasts is seen, not guessed. Hovering holds nothing: the line
  is short on purpose.
-->
<div
  class="pointer-events-none fixed inset-x-0 inset-be-5 z-50 flex flex-col items-center gap-2"
  style:inset-block-end={lift === null ? undefined : `${lift}px`}
  aria-live="polite"
>
  {#each toasts.list as t (t.id)}
    <div
      class="bg-surface-inset border-border-control shadow-3 text-body pointer-events-auto relative flex items-center gap-3 overflow-hidden rounded-12 border py-2 ps-4 pe-2"
      role="status"
      in:fly={{ y: 16, duration: ms(280), easing: backOut }}
      out:fly={{ y: 8, duration: ms(160) }}
    >
      <span>{t.text}</span>
      {#if t.view}<a
          class="text-accent-label pressable rounded-8 px-2.5 py-1 font-semibold"
          href={t.view}
          onclick={() => dismiss(t.id)}
        >
          View
        </a>
      {:else if t.undo}
        <button
          type="button"
          class="text-accent-label hover:bg-accent-surface pressable rounded-8 px-2.5 py-1 font-semibold"
          onclick={() => {
            if (t.undo) void runUndo(t.undo, (line) => toast(line));
            dismiss(t.id);
          }}
        >
          Undo
        </button>
        <span class="toast-fuse bg-accent-line absolute start-0 inset-be-0 h-0.5" aria-hidden="true"
        ></span>
      {:else}
        <span class="w-1"></span>
      {/if}
    </div>
  {/each}
</div>

<style>
  /* The time left to take it back: 7 s, the same as the toast's own clock. */
  .toast-fuse {
    animation: fuse 7s linear both;
  }
  @keyframes fuse {
    from {
      inline-size: 100%;
    }
    to {
      inline-size: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .toast-fuse {
      display: none;
    }
  }
</style>
