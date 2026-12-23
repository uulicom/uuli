<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { LinkedText } from './toast.svelte.ts';

  /** A line with one link in it, in the style of the app's inline links. */
  let { line }: { line: LinkedText & { sampleText?: string } } = $props();
</script>

{#if platform.sample && line.sampleText}
  {line.sampleText}
{:else}
  {line.before}<a
    href={line.href}
    class="text-accent-label font-medium underline-offset-2 hover:underline"
  >
    {line.text}
  </a>{line.after}
{/if}
