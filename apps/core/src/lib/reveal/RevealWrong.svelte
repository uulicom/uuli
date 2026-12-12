<script lang="ts">
  import type { Observation } from '@uuli/contract';
  import NotRight from '#lib/truth/NotRight.svelte';
  import { fixes, loadFixes, reopen } from './fixes.svelte.ts';

  /**
   * "That's wrong" under one reveal line, bound to its claim by id: the user ticks which sentences
   * are wrong and may say what is right (`NotRight`). A line replaced before shows their
   * correction, read through the truth layer, with Undo through the change that replaced it.
   */
  let { observation }: { observation: Observation } = $props();

  const fix = $derived(fixes.by[observation.id]);
  /** Corrected here just now: "Not right?" keeps its own Undo and "Still right?" in view. */
  let pressed = $state(false);
  let busy = $state(false);
  let failed = $state(false);

  async function undo() {
    busy = true;
    failed = !(await reopen(observation));
    busy = false;
  }
</script>

<div class="wrong">
  {#if fix && !pressed}
    <p class="said">
      <span class="tag">{fix.words ? 'You corrected' : 'You said this is wrong'}</span>
      {#if fix.words}<span class="words">{fix.words}</span>{/if}
    </p>
    <button type="button" class="quiet" disabled={busy} onclick={undo}>Undo</button>
  {:else}
    <NotRight
      query={{ claim: observation.claimId ?? '' }}
      label="That's wrong"
      about={`the line "${observation.claim}"`}
      onsaved={() => {
        pressed = true;
        void loadFixes();
      }}
      onundone={() => {
        pressed = false;
        void loadFixes();
      }}
    />
  {/if}
  {#if failed}<p class="failed" role="alert">That did not save. Try again.</p>{/if}
</div>

<style>
  .wrong {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    margin-block-start: 0.75rem;
  }
  .said {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin: 0;
    padding: 0.5rem 0.75rem;
    border-radius: 0.75rem;
    background: var(--color-accent-surface);
  }
  .tag {
    font-size: var(--text-level-6);
    color: var(--color-content-muted);
  }
  .words {
    color: var(--color-content-primary);
  }
  .quiet {
    block-size: 2rem;
    padding-inline: 0.75rem;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--color-action-quiet-label);
    font: inherit;
    cursor: pointer;
  }
  .failed {
    margin: 0;
    color: var(--color-status-danger-label);
  }
</style>
