<script lang="ts">
  let { label }: { label?: string } = $props();
</script>

<span
  title={label}
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : true}
  class="activity-spinner inline-block size-3.5 shrink-0 rounded-full border-2 border-accent border-e-transparent motion-safe:animate-spin"
></span>
