<script lang="ts" generics="T extends string">
  /**
   * A few views of one thing, side by side: pick one. Arrow keys move, as in a Mac's own. One
   * thumb slides under the choice, so a switch is seen as a move, not as two buttons changing.
   */
  let {
    value = $bindable(),
    options,
    label
  }: {
    value: T;
    options: { id: T; label: string; count?: number }[];
    label: string;
  } = $props();

  let group = $state<HTMLElement | undefined>();
  /** Where the thumb sits: from the group's inline start, and how wide. */
  let thumb = $state<{ at: number; size: number } | null>(null);
  /** The thumb does not slide in from nowhere the first time it is placed. */
  let placed = $state(false);

  function place() {
    const el = group?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!group || !el) return (thumb = null);
    const rtl = getComputedStyle(group).direction === 'rtl';
    const at = rtl ? group.clientWidth - el.offsetLeft - el.offsetWidth : el.offsetLeft;
    thumb = { at, size: el.offsetWidth };
    requestAnimationFrame(() => (placed = true));
  }

  $effect(() => {
    void value;
    void options;
    place();
  });
  $effect(() => {
    if (!group) return;
    // A count that changes, or a font that arrives, moves the edges.
    const watch = new ResizeObserver(place);
    watch.observe(group);
    return () => watch.disconnect();
  });

  function key(e: KeyboardEvent) {
    const i = options.findIndex((o) => o.id === value);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    value = options[(i + step + options.length) % options.length].id;
    queueMicrotask(() => group?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  }
</script>

<div
  bind:this={group}
  role="radiogroup"
  aria-label={label}
  tabindex="-1"
  class="bg-surface-sunken border-border-subtle relative inline-flex gap-0.5 rounded-10 border p-0.5"
  onkeydown={key}
>
  {#if thumb}
    <span
      class="bg-surface-page dark:bg-surface-inset shadow-1 pointer-events-none absolute inset-y-0.5 rounded-8 {placed
        ? 'ease-spring transition-[inset-inline-start,inline-size] duration-(--motion-base)'
        : ''}"
      style:inset-inline-start="{thumb.at}px"
      style:inline-size="{thumb.size}px"
      aria-hidden="true"
    ></span>
  {/if}
  {#each options as o (o.id)}
    <button
      type="button"
      role="radio"
      aria-checked={value === o.id}
      tabindex={value === o.id ? 0 : -1}
      class="text-small pressable relative flex h-7 items-center gap-1.5 rounded-8 px-3 font-medium {value ===
      o.id
        ? 'text-accent-label dark:text-content-primary font-semibold'
        : 'text-content-secondary hover:text-content-primary'}"
      onclick={() => (value = o.id)}
    >
      {o.label}
      {#if o.count !== undefined}
        <span class="text-content-muted text-caption tabular-nums">{o.count}</span>
      {/if}
    </button>
  {/each}
</div>
