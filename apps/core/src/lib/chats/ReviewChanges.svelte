<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import type { reviewChanges } from './workflow-activity.ts';

  let {
    rework,
    busy,
    submit,
    note = $bindable(''),
    compact = false
  }: {
    rework: NonNullable<ReturnType<typeof reviewChanges>>;
    busy: boolean;
    note?: string;
    compact?: boolean;
    submit: (note: string) => void;
  } = $props();
</script>

<section
  class="grid min-w-0 rounded-12 border border-accent-line bg-surface-card text-small {compact
    ? 'gap-1.5 p-2'
    : 'gap-2 p-3'}"
>
  <h3 class="font-semibold">
    {rework.blockers.length}
    {rework.blockers.length === 1 ? 'blocker' : 'blockers'} for {rework.builder}
  </h3>
  <ol
    class="grid list-decimal gap-1 ps-5 {compact
      ? 'max-h-14'
      : 'max-h-32'} overflow-auto overscroll-contain copyable wrap-anywhere"
  >
    {#each rework.blockers as finding}
      <li>
        {finding.summary}
        {#if finding.reviewers}
          <span class="text-caption text-content-muted"> · {finding.reviewers}</span>
        {/if}
      </li>
    {/each}
  </ol>
  <textarea
    class="field w-full p-2"
    rows={compact ? 1 : 2}
    aria-label={'Extra notes for ' + rework.builder + ' (optional)'}
    placeholder="Extra notes (optional)"
    maxlength="40000"
    disabled={busy}
    title="Enter to send blockers back, Shift+Enter for a new line"
    onkeydown={(e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!e.repeat && !busy) submit(note.trim());
    }}
    bind:value={note}></textarea>
  <Button
    class="h-auto! min-h-8.5 whitespace-normal! py-1 wrap-anywhere"
    disabled={busy}
    onclick={() => submit(note.trim())}
  >
    Send blockers back to {rework.builder}
  </Button>
</section>
