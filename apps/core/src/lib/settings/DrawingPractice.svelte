<script lang="ts">
  import Button from '#lib/ui/Button.svelte';

  // Keep the example entirely local. Only the real pill can take a picture or start a chat.
  let paths = $state<string[]>([]);
  let example = $state(false);
  let pointer: number | undefined;
  function point(e: PointerEvent) {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return [
      (((e.clientX - box.x) * 1000) / box.width).toFixed(1),
      (((e.clientY - box.y) * 160) / box.height).toFixed(1)
    ].join(' ');
  }
  function start(e: PointerEvent) {
    if (e.button !== 0 || pointer !== undefined) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    example = false;
    paths.push('M' + point(e) + 'l0 0');
  }
  function move(e: PointerEvent) {
    if (pointer === e.pointerId) paths[paths.length - 1] += 'L' + point(e);
  }
  function end(e: PointerEvent) {
    if (e.pointerId === pointer) pointer = undefined;
  }
  function reset(show: boolean) {
    pointer = undefined;
    paths = [];
    example = show;
  }
</script>

<div class="bg-surface-inset mt-1 grid gap-2 rounded-10 p-3">
  <div class="flex flex-wrap items-center justify-between gap-1">
    <p class="text-small font-semibold">Practice circling Export</p>
    {#if example || paths.length}
      <Button variant="quiet" size="sm" onclick={() => reset(false)}>Clear marks</Button>
    {:else}
      <Button variant="quiet" size="sm" onclick={() => reset(true)}>Show example</Button>
    {/if}
  </div>
  <button
    type="button"
    aria-label="Draw here or press Enter to see a circle around Export"
    class="bg-surface-card border-border-subtle relative flex touch-none items-center justify-between gap-2 overflow-hidden rounded-8 border px-7 cursor-crosshair select-none"
    style:block-size="6rem"
    onpointerup={end}
    onpointercancel={end}
    onpointerdown={start}
    onpointermove={move}
    onlostpointercapture={end}
    onclick={(e) => {
      if (!e.detail) reset(true);
    }}
  >
    <span class="text-body font-semibold">Weekly report</span>
    <span class="border-border-control text-small relative rounded-8 border px-3 py-1 font-medium">
      Export
      {#if example}
        <span class="example absolute"></span>
      {/if}
    </span>
    <svg
      viewBox="0 0 1000 160"
      preserveAspectRatio="none"
      aria-hidden="true"
      class="text-accent-label pointer-events-none absolute inset-0 size-full"
    >
      {#each paths as d}
        <path
          {d}
          fill="none"
          stroke="currentColor"
          stroke-width="4"
          stroke-linecap="round"
          stroke-linejoin="round"
          vector-effect="non-scaling-stroke"
        />
      {/each}
    </svg>
  </button>
  <p class="text-body">“Move this button next to the title.”</p>
  <p class="text-small text-content-muted">
    Draw here without a shortcut. This example doesn’t record or send anything.
  </p>
</div>

<style>
  .example {
    inset: -0.75rem;
    border: 3px solid var(--color-accent-label);
    border-radius: 50%;
    transform: rotate(-6deg);
  }
</style>
