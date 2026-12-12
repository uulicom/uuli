<script lang="ts">
  import type { FeatureId } from '@uuli/platform';
  import { platform } from '#lib/platform.svelte.ts';

  /**
   * Why the control beside it is greyed out, in one short line ("Not available on Windows yet").
   * Plain text, not only a tooltip: a disabled button takes no focus, so its title would be out
   * of reach for a keyboard, while this line is read in turn. Nothing when the feature works.
   * `named` leads with the feature's name, for a line that stands apart from its controls.
   */
  let { feature, named = false }: { feature: FeatureId; named?: boolean } = $props();

  const reason = $derived(platform.why(feature));
</script>

{#if reason}
  <span class="text-caption text-content-muted">
    {named ? `${platform.label(feature)}: ${reason}` : reason}
  </span>
{/if}
