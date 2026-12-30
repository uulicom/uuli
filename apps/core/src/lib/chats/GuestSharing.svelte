<script lang="ts">
  let {
    recent = $bindable(true),
    disabled = false
  }: {
    recent?: boolean;
    disabled?: boolean;
  } = $props();
</script>

<label
  class="flex cursor-pointer items-start gap-2 text-small text-content-secondary"
  title="Guests can look up three short excerpts. With file access on, they can check run results and read project files."
>
  <input
    type="checkbox"
    class="mt-0.5 size-4 shrink-0 accent-accent"
    bind:checked={recent}
    {disabled}
  />
  Include a summary and up to six recent messages
</label>
