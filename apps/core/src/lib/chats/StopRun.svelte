<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { canStop, stops, stopRun } from './sidebar-runs.svelte.ts';

  let { run }: { run: { id: string; title: string; runstate: string; previewRunning?: boolean } } =
    $props();
  const status = $derived(stops[run.id]);
</script>

{#if status || canStop(run)}
  <Button
    size="sm"
    variant="danger"
    title={'Stop run · ' + run.title}
    disabled={!!status}
    onclick={() => void stopRun(run.id)}
  >
    <Icon name="stop" size={14} />
    {status === 'stopping' ? 'Stopping...' : status ? 'Stopped' : 'Stop run'}
  </Button>
{/if}
