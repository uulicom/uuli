<script lang="ts">
  import type { RunEnvelope } from '../server/workflows/envelope.ts';
  let { posture, setup }: { posture: RunEnvelope['posture']; setup?: boolean } = $props();
</script>

{#if posture === 'plan'}
  The team can research and plan. No edits or commands.
{:else}
  {posture === 'auto_worktree'
    ? 'Teammates can edit or delete files and run sandboxed commands in isolated copies.'
    : 'Teammates ask before editing files or running commands in isolated copies.'}
  Uuli saves local Git snapshots on separate branches.
  {#if posture === 'auto_worktree' && setup}
    Package managers and their scripts can reach approved registries from these copies.
  {/if}
{/if}
