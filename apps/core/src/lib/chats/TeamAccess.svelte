<script lang="ts">
  import Toggle from '#lib/ui/Toggle.svelte';
  let {
    graph,
    needsCombine,
    coordinate = $bindable(),
    combine = $bindable(),
    busy
  }: {
    graph: boolean;
    needsCombine: boolean;
    coordinate: boolean;
    combine: boolean;
    busy: boolean;
  } = $props();
</script>

{#if graph}
  <div class="flex items-center justify-between gap-3">
    <div>
      Let parallel agents coordinate
      <p class="text-caption text-content-secondary">
        Agents with matching inputs share messages, paths and results across profiles. Permissions
        stay separate.
      </p>
    </div>
    <Toggle label="Let parallel agents coordinate" disabled={busy} bind:checked={coordinate} />
  </div>
{/if}
{#if needsCombine}
  <div class="flex items-center justify-between gap-3">
    <div>
      Combine eligible text edits
      <p class="text-caption text-content-secondary">
        Use a fresh copy with Undo, including approved revisions. Originals stay untouched.
      </p>
    </div>
    <Toggle label="Combine eligible text edits" disabled={busy} bind:checked={combine} />
  </div>
{/if}
