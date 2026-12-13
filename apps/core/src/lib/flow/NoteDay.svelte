<script lang="ts">
  import Toggle from '#lib/ui/Toggle.svelte';
  let { noteDay = $bindable(false) }: { noteDay: boolean } = $props();
</script>

<label
  class="text-small text-content-secondary flex w-full max-w-[28rem] cursor-pointer items-center justify-between gap-4 py-2 text-start"
>
  <span>
    <strong class="text-content-primary block">Note my day after the scan</strong>
    Keep checking the sources I allow and track which app is in front. Pause anytime in Settings.
  </span>
  <Toggle label="Note my day after the scan" bind:checked={noteDay} />
</label>
