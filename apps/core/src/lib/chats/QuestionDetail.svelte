<script lang="ts">
  let { detail }: { detail: string } = $props();
</script>

{#if detail.length <= 220}
  <p class="copyable whitespace-pre-wrap wrap-anywhere text-small text-content-secondary">
    {detail}
  </p>
{:else}
  <details class="min-w-0 text-small text-content-secondary">
    <summary class="cursor-pointer w-fit rounded-6 text-accent-label">More context</summary>
    <p class="mt-1 copyable whitespace-pre-wrap wrap-anywhere">{detail}</p>
  </details>{/if}
