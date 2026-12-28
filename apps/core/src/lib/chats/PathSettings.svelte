<script lang="ts">
  import type { StageDefinition } from '@uuli/contract';
  let {
    options = $bindable(),
    resultsOnly = false,
    review = false
  }: {
    options: Pick<StageDefinition, 'forEach' | 'integrate' | 'revisions'>;
    resultsOnly?: boolean;
    review?: boolean;
  } = $props();
</script>

<div class="grid gap-2 text-small">
  <label class="flex gap-2 items-center">
    <input
      type="checkbox"
      checked={!!options.forEach}
      onchange={(e) => {
        options.forEach = e.currentTarget.checked ? { max: 12, concurrency: 3 } : undefined;
        if (options.forEach) options.integrate = undefined;
      }}
    />
    For each item in the previous result
  </label>
  {#if options.forEach}
    <div class="flex flex-wrap gap-3">
      <label>
        Maximum items <input
          class="field w-16 p-1"
          type="number"
          min="1"
          max="16"
          bind:value={options.forEach.max}
        />
      </label>
      <label>
        At once <input
          class="field w-16 p-1"
          type="number"
          min="1"
          max={options.forEach.max}
          bind:value={options.forEach.concurrency}
        />
      </label>
    </div>
    <p class="text-content-secondary">
      Each item gets a separate {resultsOnly ? 'chat' : 'worktree'}. The next step waits for all
      results. Folder and app limits still apply.
    </p>
  {:else if !resultsOnly}
    <label class="flex gap-2 items-center">
      <input type="checkbox" bind:checked={options.integrate} /> Combine input files in a fresh worktree
    </label>
    {#if options.integrate}<p class="text-content-secondary">
        Combine eligible text edits with Undo. Resolve overlapping edits here before review.
        Unsupported changes pause the run.
      </p>{/if}
  {/if}
  {#if review && !resultsOnly}
    <label>
      Revision rounds <input
        class="field w-16 p-1"
        type="number"
        min="0"
        max="5"
        value={options.revisions ?? 0}
        onchange={(e) => (options.revisions = e.currentTarget.valueAsNumber)}
      />
    </label>
    <p class="text-content-secondary">
      Return blockers to the responsible builders, combine again and repeat review. Set 0 to pause
      on blockers.
    </p>
  {/if}
</div>
