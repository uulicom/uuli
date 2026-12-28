<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import type { ChatMode } from './models.ts';

  type Step = {
    key: string;
    mode: ChatMode;
    eligible: boolean;
    set: (mode: ChatMode) => void;
  };
  let { steps }: { steps: Step[] } = $props();
  const eligible = $derived(steps.filter((s) => s.eligible));
  const allAuto = $derived(eligible.every((s) => s.mode === 'auto'));
  const selection = $derived(JSON.stringify(eligible.map((s) => s.key)));
  let previous = $state<{ selection: string; modes: ChatMode[] }>();
  // Don't restore permissions over a subsequent individual edit or a different team.
  $effect(() => {
    if (previous && (!allAuto || previous.selection !== selection)) previous = undefined;
  });

  function change() {
    if (allAuto) {
      const undo = previous;
      if (undo?.selection === selection) eligible.forEach((s, i) => s.set(undo.modes[i]));
      previous = undefined;
    } else {
      previous = { selection, modes: eligible.map((s) => s.mode) };
      for (const step of eligible) step.set('auto');
    }
  }
</script>

{#if eligible.length}
  <div class="flex flex-wrap gap-x-3 gap-y-1.5 items-center">
    <Button size="sm" variant="secondary" disabled={allAuto && !previous} onclick={change}>
      {allAuto ? (previous ? 'Undo Auto' : 'Already on Auto') : 'Set all to Auto'}
    </Button>
    <span class="flex-1 min-w-40 text-caption text-content-secondary" role="status">
      {#if eligible.length !== steps.length}
        {eligible.length} of {steps.length} steps support Auto.
      {:else if allAuto}
        All steps use Auto.
      {:else if eligible.some((s) => s.mode === 'plan')}
        Includes Plan steps.
      {/if}
      Auto can edit without asking. Review pauses stay in place.
    </span>
  </div>
{/if}
