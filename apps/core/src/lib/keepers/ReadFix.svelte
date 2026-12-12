<script lang="ts">
  import { openFullDisk } from './full-disk.svelte.ts';
  import type { NotReading } from './reading.ts';

  /** The fix for a read that is off: its switch in Settings, or Full Disk Access. */
  let { gap }: { gap: NotReading } = $props();
</script>

{#if gap.fix === 'switch'}
  <a
    href="/settings#day"
    class="text-accent-label font-semibold underline-offset-2 hover:underline"
  >
    {gap.action}
  </a>
{:else}
  <button
    type="button"
    class="text-accent-label font-semibold underline-offset-2 hover:underline"
    onclick={openFullDisk}
  >
    {gap.action}
  </button>
{/if}
