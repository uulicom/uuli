<script lang="ts">
  let { detail }: { detail: string } = $props();
</script>

<details class="min-w-0 text-small text-content-secondary">
  <summary class="cursor-pointer w-fit rounded-6 text-accent-label">Why this matters</summary>
  <p class="mt-1 copyable whitespace-pre-wrap wrap-anywhere">{detail}</p>
</details>
