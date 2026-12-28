<script lang="ts">
  import type { Details } from './workflow-activity.ts';
  let {
    review,
    approved = $bindable(false)
  }: { review: NonNullable<Details['integration']>; approved?: boolean } = $props();
</script>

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
