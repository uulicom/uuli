<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import type { ChatMode } from './models.ts';

  type Step = {
    key: string;
    mode: ChatMode;
    eligible: boolean;
    set: (mode: ChatMode) => void;
  };
  let { steps, reason }: { steps: Step[]; reason?: string } = $props();
  const eligible = $derived(reason ? [] : steps.filter((s) => s.eligible));
  const allAuto = $derived(eligible.length > 0 && eligible.every((s) => s.mode === 'auto'));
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

<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-12 bg-surface-inset px-3 py-2.5">
  <div class="min-w-36 flex-1 text-caption text-content-secondary" role="status">
    {#if !eligible.length}
      {reason || 'Choose a compatible agent with Developer Mode to use Auto.'}
    {:else}
      <strong class="block text-small text-content-primary">
        {allAuto && eligible.length === steps.length
          ? 'All steps use Auto.'
          : eligible.length !== steps.length
            ? eligible.length + ' of ' + steps.length + ' steps support Auto.'
            : 'Team permissions'}
      </strong>
      {eligible.some((s) => s.mode === 'plan')
        ? 'Auto allows edits even on Plan steps.'
        : 'Auto allows edits without asking.'} Review pauses stay in place.
    {/if}
  </div>
  {#if previous && allAuto}
    <Button size="sm" variant="quiet" onclick={change}>Undo Auto</Button>
  {/if}
  <Button size="sm" variant="secondary" disabled={!eligible.length || allAuto} onclick={change}>
    <Icon name={allAuto ? 'check' : 'rocket'} size={15} />Set all to Auto
  </Button>
</div>
