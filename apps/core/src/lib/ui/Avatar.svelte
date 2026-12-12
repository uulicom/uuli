<script lang="ts">
  /**
   * Who said it: an initial on a tint. The tint is chosen from the name, so the same person
   * always wears the same one, and it is one of the four brand colours (or a calm blue) turned far down.
   */
  let {
    name,
    size = 28,
    you = false
  }: { name: string | null; size?: number; you?: boolean } = $props();

  const TINTS = ['band-1', 'band-2', 'band-3', 'band-4', 'status-busy'];
  const clean = $derived((name ?? '').replace(/^(You to |#)/, '').trim());
  const initial = $derived(you ? 'You' : (clean.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase());
  const band = $derived.by(() => {
    let h = 7;
    for (const c of clean) h = (h * 33) ^ c.charCodeAt(0);
    return TINTS[Math.abs(h) % TINTS.length];
  });
</script>

<span
  class="inline-flex shrink-0 items-center justify-center rounded-full font-semibold {you
    ? 'bg-accent-surface text-accent-label'
    : 'text-content-primary'}"
  style:inline-size="{size}px"
  style:block-size="{size}px"
  style:font-size="{you ? Math.round(size * 0.32) : Math.round(size * 0.42)}px"
  style:background={you
    ? undefined
    : `color-mix(in oklab, var(--color-${band}) 30%, var(--color-surface-inset))`}
  aria-hidden="true"
>
  {initial}
</span>
