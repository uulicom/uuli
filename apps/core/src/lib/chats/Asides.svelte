<script lang="ts">
  // Uuli's own lines about an answer, beside it and never written into it: a clash, what a day
  // holds, what a tool did or did not do. Each names the sentence it is about, when it is about one.
  // Decision: docs/decisions/2026-12-08_facts-hold-between-answers.md.
  import type { Aside } from './progress.ts';

  let { asides }: { asides: Aside[] } = $props();
</script>

{#each asides as a, i (i)}
  <p class="text-content-muted text-caption">
    {#if a.sentence}
      <mark class="bg-surface-card text-content-secondary rounded-4 px-1">"{a.sentence}"</mark>
    {/if}
    {a.text}
  </p>
{/each}
