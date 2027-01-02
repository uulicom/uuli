<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  let {
    noteDay = $bindable(false),
    disabled = false,
    apps = false
  }: { noteDay: boolean; disabled?: boolean; apps?: boolean } = $props();
</script>

<label
  class={[
    'text-small text-content-secondary flex w-full max-w-[28rem] items-center justify-between gap-4 py-2 text-start',
    { 'cursor-pointer': !disabled }
  ]}
>
  <span>
    <strong class="text-content-primary block">Note my day after the scan</strong>
    {#if platform.os === 'linux'}
      <span class="block min-h-[2lh]">
        {#if disabled}
          Choose apps, sites, AI agents or files with a folder to enable day notes.
        {:else if apps}
          Check selected sources and note the active app when available. Window titles start off.
        {:else}
          Keep checking selected sources. Pause anytime in Settings.
        {/if}
      </span>
    {:else}Keep checking the sources I allow and track which app is in front. Pause anytime in
      Settings.{/if}
  </span>
  <Toggle label="Note my day after the scan" {disabled} bind:checked={noteDay} />
</label>
