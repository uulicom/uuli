<script lang="ts">
  import RecoveryFile from './RecoveryFile.svelte';
  import type { Details } from './workflow-activity.ts';
  let {
    review,
    approved = $bindable(false)
  }: { review: NonNullable<Details['integration']>; approved?: boolean } = $props();
</script>

{#if review.recovery}
  {const recovery = $derived(review.recovery)}
  <section class="grid grid-cols-1 gap-4 text-body min-w-0">
    <div>
      <h3 class="font-display font-semibold text-heading">Review starting files</h3>
      <p class="text-content-secondary mt-1.5">
        Files from <strong class="text-content-primary">{recovery.source}</strong> changed before {recovery.count ===
        1
          ? 'the next step'
          : 'the next ' + recovery.count + ' steps'} started.
      </p>
    </div>
    {#if recovery.problem || !review.files.length}
      <p role="alert" class="rounded-10 bg-status-caution-surface text-status-caution-label p-3">
        {recovery.problem ||
          'Uuli couldn’t verify the starting copy. Check the worker chat before continuing.'}
      </p>
    {:else}
      <div>
        <h4 class="mb-2 font-medium text-small text-content-secondary">
          {review.files.length} changed {review.files.length === 1 ? 'file' : 'files'}
        </h4>
        <div
          class="divide-y divide-border-subtle rounded-12 border border-border-subtle bg-surface-card"
        >
          {#each review.files as file (file.name)}
            <RecoveryFile {file} />
          {/each}
        </div>
      </div>
      <label class="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          class="size-4 shrink-0 mt-0.5 accent-(--color-accent)"
          bind:checked={approved}
        />
        <span>
          Use these exact files as the starting copy for {recovery.count === 1
            ? 'this step'
            : 'all ' + recovery.count + ' steps'}.
          <span class="block mt-1 text-small text-content-secondary">
            Your original checkout stays unchanged.
          </span>
        </span>
      </label>
    {/if}
  </section>
{:else}
  <section class="grid gap-3 text-small min-w-0">
    <div>
      <h3 class="font-semibold text-body">Review files before combining</h3>
      <p class="text-content-secondary mt-1">
        The builders have finished. These changes need your approval before the integration step can
        start. Your original checkout stays unchanged.
      </p>
    </div>
    {#each review.files as file}
      <div class="grid gap-2 min-w-0 border border-border-control rounded-12 p-3">
        <strong class="font-mono wrap-anywhere">{file.name}</strong>
        <p class="text-status-caution-label">{file.why}</p>
        {#if file.before !== null}
          <details>
            <summary class="cursor-pointer text-content-secondary">Current contents</summary>
            <pre
              class="copyable max-h-52 overflow-auto text-caption p-3 bg-surface-sunken rounded-8">{file.before}</pre>
          </details>
        {/if}
        <span class="text-content-secondary">
          {file.before === null ? 'New file' : 'Proposed contents'}
        </span>
        <pre
          class="copyable max-h-64 overflow-auto text-caption p-3 bg-surface-sunken rounded-8">{file.text}</pre>
      </div>
    {/each}
    <label class="flex gap-2 items-start">
      <input
        type="checkbox"
        class="size-4 shrink-0 mt-0.5 accent-(--color-accent)"
        bind:checked={approved}
      />
      Allow these exact changes in the integration worktree for this step only.
    </label>
  </section>
{/if}
