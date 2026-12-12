<script lang="ts">
  import type { LinkedText } from './toast.svelte.ts';

  /** A line with one link in it, in the style of the app's inline links. */
  let { line }: { line: LinkedText } = $props();
</script>

{line.before}<a
  href={line.href}
  class="text-accent-label font-medium underline-offset-2 hover:underline"
>
  {line.text}
</a>{line.after}
