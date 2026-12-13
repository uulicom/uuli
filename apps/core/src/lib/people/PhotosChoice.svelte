<script lang="ts">
  import Toggle from '#lib/ui/Toggle.svelte';
  let {
    enabled,
    disabled = false,
    onchange
  }: { enabled: boolean; disabled?: boolean; onchange: (value: boolean) => void } = $props();
</script>

<label
  class="text-small text-content-secondary flex cursor-pointer items-center justify-between gap-4 py-3"
>
  <span>
    <strong class="text-content-primary block">People in Apple Photos</strong>
    Face previews stay on this Mac. When you allow AI context, names, dates, photo counts and who appears
    together can inform AI answers and your reveal.
  </span>
  <Toggle label="People in Apple Photos" checked={enabled} {disabled} {onchange} />
</label>
