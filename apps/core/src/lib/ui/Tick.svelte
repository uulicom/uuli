<script lang="ts">
  /**
   * The tick: the one way to say Done. Pressed, the circle fills with the accent, the check
   * draws itself and one ring leaves it; only then does the thing it finished go. `checked` is
   * the truth from the list; `onpick` runs after the beat, so the tick is always seen.
   */
  let {
    checked = false,
    label,
    onpick,
    beat = $bindable(false),
    class: className = ''
  }: {
    checked?: boolean;
    /** What ticking does, said in full: "Done: Send the invoice". */
    label: string;
    onpick: () => void | Promise<void>;
    /** True for the moment between the press and the thing going: bind it to strike a title. */
    beat?: boolean;
    class?: string;
  } = $props();

  const on = $derived(checked || beat);

  async function pick() {
    if (beat) return;
    if (checked) return void onpick();
    beat = true;
    const quick = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    await new Promise((r) => setTimeout(r, quick ? 0 : 320));
    try {
      await onpick();
    } finally {
      beat = false;
    }
  }
</script>

<button
  type="button"
  class="pressable relative flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] {on
    ? 'bg-accent border-accent text-content-inverted'
    : 'border-border-strong hover:border-accent hover:bg-accent-surface text-transparent hover:text-accent'} {className}"
  aria-label={label}
  aria-pressed={checked}
  onclick={pick}
>
  {#if beat}
    <span
      class="ring-out border-accent pointer-events-none absolute inset-0 rounded-full border-2"
      aria-hidden="true"
    ></span>
  {/if}
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="3.2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="m5 12.5 4.5 4.5L19 7.5" class={beat ? 'draw-in' : ''} />
  </svg>
</button>
