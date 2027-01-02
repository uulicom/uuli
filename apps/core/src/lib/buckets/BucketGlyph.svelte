<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { kindOf } from './types.ts';

  /**
   * A bucket's mark: its kind's glyph on a soft tile in its kind's tint, turned far down. The
   * same mark on Your buckets and on the reveal's card. `quiet` drops the tint (not a bucket).
   */
  let {
    kind,
    size = 40,
    quiet = false
  }: { kind: string; size?: number; quiet?: boolean } = $props();
  const k = $derived(kindOf(kind));
</script>

<span
  class={['glyph', { quiet: quiet }]}
  style:--tint="var(--color-{k.tint})"
  style:inline-size="{size}px"
  style:block-size="{size}px"
  style:border-radius="{Math.round(size * 0.3)}px"
  aria-hidden="true"
>
  <Icon name={k.icon} size={Math.round(size * 0.5)} />
</span>

<style>
  .glyph {
    display: inline-grid;
    flex: none;
    place-items: center;
    background: color-mix(in oklab, var(--tint) 20%, var(--color-surface-inset));
    color: color-mix(in oklab, var(--tint) 62%, var(--color-content-primary));
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tint) 22%, transparent);
    transition:
      background-color var(--motion-base) var(--ease-out-soft),
      color var(--motion-base) var(--ease-out-soft);
  }
  .quiet {
    background: var(--color-surface-inset);
    color: var(--color-content-muted);
    box-shadow: none;
  }
</style>
