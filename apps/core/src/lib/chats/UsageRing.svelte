<script lang="ts">
  const circumference = 2 * Math.PI * 13;
  let { left, size = 14 }: { left?: number; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 32 32"
  fill="none"
  stroke="currentColor"
  stroke-width={size > 20 ? 3 : 4}
  aria-hidden="true"
  class="shrink-0"
>
  <circle cx="16" cy="16" r="13" opacity="0.2" />
  {#if left !== undefined}
    <circle
      cx="16"
      cy="16"
      r="13"
      stroke-dasharray="{(left / 100) * circumference} {circumference}"
      transform="rotate(-90 16 16)"
    />
  {/if}
</svg>
